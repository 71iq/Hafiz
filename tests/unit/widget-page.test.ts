/**
 * Engagement 4.10, D-24 (WP-20): the "Today's page" content widget's timeline, built over the Zayt
 * widget's entries, and its contract with the Kotlin parser.
 */
import fs from "node:fs";
import path from "node:path";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { HabitDay } from "@/lib/habit/types";
import { strings } from "@/lib/i18n/strings";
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
import { WidgetTimelineError } from "@/lib/widget/schema";
import { buildWidgetTimeline, widgetSittingPrayer, type WidgetBuildInput } from "@/lib/widget/timeline";
import type { WidgetTimeline } from "@/lib/widget/types";
import {
  at,
  CLOCK,
  D,
  days,
  entryAt,
  pagePlan,
  prayerTimes,
  widgetInput,
  type WidgetOptions,
} from "../jest/widget-input";

const done = (from: LocalDate, to: LocalDate) => days("done", from, to);
const day = (localDate: LocalDate, status: HabitDay["status"]): HabitDay => ({ localDate, status, fullMet: false });

const PAGE: PageWidgetFacts = { first: { page: 562, surah: "Surah Al-Mulk" }, start: null };
const PAGE_AR: PageWidgetFacts = { first: { page: 562, surah: "سورة الملك" }, start: null };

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

/** The entry shown at an instant, with its no-break spaces read as spaces (checked on their own below). */
function pageAt(timeline: PageWidgetTimeline, instant: Date): PageWidgetEntry {
  const found = rawPageAt(timeline, instant);
  const plain = (text: string) => text.replace(/\u00a0/g, " ");
  return {
    ...found,
    title: plain(found.title),
    detail: found.detail === null ? null : plain(found.detail),
    contentDescription: plain(found.contentDescription),
  };
}

function rawPageAt(timeline: PageWidgetTimeline, instant: Date): PageWidgetEntry {
  let found: PageWidgetEntry | null = null;
  for (const entry of timeline.entries) if (entry.startsAt <= instant.getTime()) found = entry;
  if (!found || instant.getTime() >= timeline.expiresAt) throw new Error(`No page entry at ${instant.toISOString()}`);
  return found;
}

function entry(options: WidgetOptions = {}, instant: Date = options.now ?? at(D, 9)): PageWidgetEntry {
  const { page } = build(options);
  if (!page) throw new Error("No page timeline");
  return pageAt(page, instant);
}

const OPEN = `${strings.en["w.a11y.open"]}.`;
const HOME = `${strings.en["w.a11y.home"]}.`;

describe("Today's page widget content (engagement 4.10)", () => {
  it("shows today's first due page with today's pages and the minimum, and opens the step", () => {
    const open = entry({ days: done("2026-11-11", "2026-11-22") });
    expect(open).toMatchObject({
      title: "Surah Al-Mulk, page 562",
      detail: "Today: 3 pages, minimum 1 page",
      tap: "wird",
    });
    expect(open.contentDescription).toBe(`Surah Al-Mulk, page 562. Today: 3 pages, minimum 1 page. ${OPEN}`);
  });

  it("never wraps a number away from its word", () => {
    const { page } = build({ days: done("2026-11-11", "2026-11-22") });
    expect(rawPageAt(page!, at(D, 9))).toMatchObject({
      title: "Surah Al-Mulk, page\u00a0562",
      detail: "Today: 3\u00a0pages, minimum 1\u00a0page",
    });
    const { page: arabic } = build({ days: done("2026-11-11", "2026-11-22"), language: "ar", page: PAGE_AR });
    expect(rawPageAt(arabic!, at(D, 9)).title).toBe("سورة الملك، صفحة\u00a0٥٦٢");
  });

  it("words the page in Arabic with Arabic digits", () => {
    const open = entry({ days: done("2026-11-11", "2026-11-22"), language: "ar", page: PAGE_AR });
    expect(open.title).toBe("سورة الملك، صفحة ٥٦٢");
    expect(open.detail).toBe("اليوم ٣ صفحات، والحد الأدنى صفحة واحدة");
    expect(open.contentDescription.endsWith(`${strings.ar["w.a11y.open"]}.`)).toBe(true);
  });

  it("names a later date's own first due page and count, and tomorrow's page once today is done (GR1-05)", () => {
    const later = new Map([
      [addDays(D, 1), { page: 3, surah: "Surah Al-Baqarah", pages: 4 }],
      [addDays(D, 2), { page: 40, surah: "Surah Al-Baqarah", pages: 1 }],
    ]);
    const { page } = build({
      days: done("2026-11-11", D),
      plan: { ...pagePlan(D, 0), reviewLeft: false },
      page: { ...PAGE, later },
    });
    // Today is done: the 4x2 line says where tomorrow starts, and the tap still opens Home.
    expect(pageAt(page!, at(D, 20))).toMatchObject({
      title: "Done today",
      detail: "Tomorrow: Surah Al-Baqarah, page 3",
      tap: "home",
    });
    expect(pageAt(page!, at(addDays(D, 1), 9))).toMatchObject({
      title: "Surah Al-Baqarah, page 3",
      detail: "Today: 4 pages, minimum 1 page",
      tap: "wird",
    });
    expect(pageAt(page!, at(addDays(D, 2), 9))).toMatchObject({ title: "Surah Al-Baqarah, page 40" });
    // A date with no known page keeps "Your review is ready".
    expect(pageAt(page!, at(addDays(D, 3), 9))).toMatchObject({ title: "Your review is ready" });
    // An ayah plan never names a page, even with later facts.
    const ayah = build({ days: done("2026-11-11", D), plan: { ...pagePlan(D, 0), plan: "ayah", reviewLeft: false }, page: { ...PAGE, later } });
    expect(pageAt(ayah.page!, at(addDays(D, 1), 9)).title).toBe("Your review is ready");
  });

  it("says the review is ready for later dates until LR-5, with the full minimum", () => {
    // Today is done, so tomorrow opens as an ordinary day.
    const { page } = build({ days: done("2026-11-11", D), plan: { ...pagePlan(D, 0), reviewLeft: false } });
    const tomorrow = pageAt(page!, at(addDays(D, 1), 9));
    expect(tomorrow).toMatchObject({ title: "Your review is ready", detail: "Minimum: 1 page", tap: "wird" });
    // Later dates never name a page: today's first page is the only one known.
    for (const item of page!.entries.filter((e) => CLOCK.dateOf(new Date(e.startsAt)) !== D)) {
      expect(item.title).not.toMatch(/page \d/);
    }
  });

  it("names the lighter minimum in a lighter week and the saved one on the dates after it (LR-6)", () => {
    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: D, previous: { pages: 1, minutes: 5 } };
    const { page } = build({
      days: done("2026-11-11", D),
      plan: { ...pagePlan(D, 0), reviewLeft: false },
      minimum: { pages: 1, minutes: 5 },
      lighter,
    });
    expect(pageAt(page!, at(addDays(D, 1), 9))).toMatchObject({ title: "Your review is ready", detail: "Minimum: 1 page" });
    const open = build({ days: done("2026-11-11", "2026-11-22"), minimum: { pages: 1, minutes: 5 }, lighter }).page!;
    expect(pageAt(open, at(D, 9)).detail).toBe("Today: 3 pages, minimum half a page");
  });

  it("says the review is ready for an ayah plan, with the minimum in minutes", () => {
    const ayah = { ...pagePlan(D, 0), plan: "ayah" as const };
    expect(entry({ days: done("2026-11-11", "2026-11-22"), plan: ayah, page: null })).toMatchObject({
      title: "Your review is ready",
      detail: "Minimum: 5 minutes",
      tap: "wird",
    });
  });

  it("stops naming the page once more review comes due later today", () => {
    const plan = { ...pagePlan(D, 3), moreDueAt: at(D, 15) };
    const { page } = build({ days: done("2026-11-11", "2026-11-22"), plan });
    expect(pageAt(page!, at(D, 9)).title).toBe("Surah Al-Mulk, page 562");
    expect(pageAt(page!, at(D, 15)).title).toBe("Your review is ready");
  });

  it("says Done today and opens Home once the wird is done, naming the next sitting after a prayer anchor", () => {
    const options: WidgetOptions = { days: done("2026-11-11", D), plan: { ...pagePlan(D, 0), reviewLeft: false } };
    expect(entry(options)).toMatchObject({ title: "Done today", detail: null, tap: "home" });
    expect(entry(options).contentDescription).toBe(`Done today. ${HOME}`);
    const prayer: WidgetOptions = {
      ...options,
      prayers: prayerTimes,
      anchor: { kind: "prayer", prayer: "fajr", offsetMinutes: 20 },
    };
    expect(entry(prayer)).toMatchObject({ title: "Done today", detail: "Next: tomorrow after Fajr" });
    expect(entry({ ...prayer, language: "ar" })).toMatchObject({
      title: "تمّ وِرد اليوم",
      detail: "التالي: غدًا بعد الفجر",
    });
  });

  it("keeps the page while review is left after the minimum, as Home does (DAY-KEPT, GOAL-04)", () => {
    expect(entry({ days: done("2026-11-11", D), plan: pagePlan(D, 3) })).toMatchObject({
      title: "Surah Al-Mulk, page 562",
      detail: "Today counts. Review left",
      tap: "wird",
    });
  });

  it("names a beginner's first lines and their size", () => {
    const start: PageWidgetFacts = { first: null, start: { surah: "Surah An-Nas", newLines: 3 } };
    expect(entry({ days: [], plan: pagePlan(D, 0), page: start })).toMatchObject({
      title: "Your first lines: Surah An-Nas",
      detail: "3 new lines",
      tap: "wird",
    });
    expect(entry({ days: [], plan: pagePlan(D, 0), page: start, showNumbers: false }).detail).toBeNull();
  });

  it("keeps naming a beginner's first lines after day 1, when no review exists yet", () => {
    // Day 1 memorized the first chunk of page 604; no page card exists until the page is whole.
    const start: PageWidgetFacts = { first: null, start: { surah: "Surah An-Nas", newLines: 3 } };
    const options: WidgetOptions = { days: done("2026-11-22", "2026-11-22"), plan: pagePlan(D, 0), page: start };
    expect(entryAt(build(options).main, at(D, 9)).state).toBe("open_day");
    expect(entry(options)).toMatchObject({
      title: "Your first lines: Surah An-Nas",
      detail: "3 new lines",
      tap: "wird",
    });
    // The evening and later dates too, without today's size on a later date.
    const { page } = build(options);
    expect(pageAt(page!, at(D, 21, 30)).title).toBe("Your first lines: Surah An-Nas");
    for (const item of page!.entries) expect(item.title).not.toBe("Your review is ready");
    // Minimum met with new lines still left: the first lines with "Today counts. Review left".
    const keptOptions = { ...options, days: done("2026-11-22", D), plan: { ...pagePlan(D, 0), reviewLeft: true } };
    expect(entry(keptOptions)).toMatchObject({
      title: "Your first lines: Surah An-Nas",
      detail: "Today counts. Review left",
    });
    // Tomorrow opens as an ordinary day: the first lines, without today's size.
    const tomorrow = pageAt(build(keptOptions).page!, at(addDays(D, 1), 9));
    expect(tomorrow).toMatchObject({ title: "Your first lines: Surah An-Nas", detail: null, tap: "wird" });
    const arabic = entry({
      ...options,
      language: "ar",
      page: { first: null, start: { surah: "سورة الناس", newLines: 3 } },
    });
    expect(arabic.title).not.toBe(strings.ar["wp.ayah"]);
  });

  it("says Done today on a milestone, return or earn-back day only once no review is left", () => {
    const cases: Record<"milestone" | "welcome" | "earn_back_done", WidgetOptions> = {
      milestone: { days: done("2026-11-17", D) },
      welcome: { days: [...done("2026-11-01", "2026-11-10"), day(D, "done")] },
      earn_back_done: { days: [...done("2026-11-08", "2026-11-19"), day(D, "done")], now: at(D, 13) },
    };
    for (const [state, base] of Object.entries(cases)) {
      const instant = base.now ?? at(D, 9);
      const left = { ...base, plan: pagePlan(D, 2) };
      expect(entryAt(build(left).main, instant).state).toBe(state);
      expect(entry(left, instant)).toMatchObject({
        title: "Surah Al-Mulk, page 562",
        detail: "Today counts. Review left",
        tap: "wird",
      });
      const finished = { ...base, plan: { ...pagePlan(D, 0), reviewLeft: false } };
      expect(entry(finished, instant)).toMatchObject({ title: "Done today", tap: "home" });
    }
    // After more review comes due later today, review is left for certain.
    const later = { ...cases.milestone, plan: { ...pagePlan(D, 0), reviewLeft: false, moreDueAt: at(D, 15) } };
    expect(entry(later, at(D, 9)).title).toBe("Done today");
    expect(entry(later, at(D, 16))).toMatchObject({
      title: "Your review is ready",
      detail: "Today counts. Review left",
    });
  });

  it("says yesterday still counts while its make-up is open", () => {
    const makeUp = entry({ days: done("2026-11-11", "2026-11-21") });
    expect(makeUp).toMatchObject({ title: "Surah Al-Mulk, page 562", detail: "Yesterday still counts", tap: "wird" });
    expect(makeUp.contentDescription.endsWith(HOME)).toBe(true);
  });

  it("asks nothing on a day off and opens Home", () => {
    expect(entry({ days: [...done("2026-11-11", "2026-11-22"), day(D, "excused")] })).toMatchObject({
      title: "Surah Al-Mulk, page 562",
      detail: null,
      tap: "home",
    });
  });

  it("keeps figures off the second line with Show numbers off, and the page reference on", () => {
    expect(entry({ days: done("2026-11-11", "2026-11-22"), showNumbers: false })).toMatchObject({
      title: "Surah Al-Mulk, page 562",
      detail: null,
    });
  });

  it("has no timeline without a hifz plan, so the widget shows its neutral state", () => {
    expect(build({ plan: { ...pagePlan(D, 0), plan: "none" } }).page).toBeNull();
  });

  it("carries no count, Zayt, urgency or Quran text", () => {
    const urgent = /midnight|tonight|hurry|left today|streak|\d+ (hours|days)/i;
    for (const options of [
      { days: done("2026-09-01", "2026-11-22"), now: at(D, 21, 30) },
      { days: done("2026-09-01", "2026-11-22"), now: at(D, 23, 30) },
      { days: done("2026-11-08", "2026-11-19"), now: at(D, 13) },
    ] satisfies WidgetOptions[]) {
      for (const item of build(options).page!.entries) {
        expect([item.title, urgent.test(item.title)]).toEqual([item.title, false]);
        expect([item.detail, urgent.test(item.detail ?? "")]).toEqual([item.detail, false]);
      }
    }
  });
});

describe("Today's page widget timeline", () => {
  it("follows the Zayt widget's entries, changes only with its content and ends with it", () => {
    for (const language of ["en", "ar"] as const) {
      const { main, page } = build({
        days: done("2026-11-11", "2026-11-22"),
        language,
        page: language === "ar" ? PAGE_AR : PAGE,
      });
      expect(page!.generatedAt).toBe(main.generatedAt);
      expect(page!.expiresAt).toBe(main.expiresAt);
      expect(page!.entries.length).toBeLessThanOrEqual(main.entries.length);
      const starts = new Set(main.entries.map((item) => item.startsAt));
      for (const item of page!.entries) expect(starts.has(item.startsAt)).toBe(true);
      for (let index = 1; index < page!.entries.length; index += 1) {
        const [a, b] = [page!.entries[index - 1], page!.entries[index]];
        expect([a.title, a.detail, a.tap]).not.toEqual([b.title, b.detail, b.tap]);
      }
      // At every Zayt entry the page widget is in the matching state: done opens Home, open the step.
      for (const item of main.entries) {
        const shown = pageAt(page!, new Date(item.startsAt));
        if (item.state === "done") expect(shown.tap).toBe("home");
      }
      expect(page!.direction).toBe(language === "ar" ? "rtl" : "ltr");
      expect(() => serializePageWidgetTimeline(page!)).not.toThrow();
    }
  });

  it("fits every surah name the app stores, in both languages, with the longest second lines", () => {
    // The surahs table holds English meanings ("The Sincerity") and Arabic names; the reminders and
    // this widget name a surah as "Surah {{name}}" / "سورة {{name}}" (notifSurahName).
    const english = (
      JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../assets/data/surah-english-names.json"), "utf8")) as {
        name_english: string;
      }[]
    ).map((row) => `Surah ${row.name_english}`);
    const arabic = (
      JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../assets/data/quran-data.json"), "utf8")) as {
        tables: { surahs: { name_arabic: string }[] };
      }
    ).tables.surahs.map((row) => `سورة ${row.name_arabic}`);
    expect(english).toHaveLength(114);
    const minimum = { pages: 20, minutes: 240 };
    for (const [language, names] of [
      ["en", english],
      ["ar", arabic],
    ] as const) {
      for (const surah of names) {
        const open = build({
          days: done("2026-11-11", "2026-11-22"),
          language,
          minimum,
          plan: pagePlan(D, 99),
          page: { first: { page: 604, surah }, start: null },
        }).page!;
        const start = build({
          days: [],
          language,
          plan: pagePlan(D, 0),
          page: { first: null, start: { surah, newLines: 15 } },
        }).page!;
        for (const timeline of [open, start]) {
          for (const item of timeline.entries) {
            expect([surah, item.title.length <= PAGE_WIDGET_TITLE_MAX]).toEqual([surah, true]);
            expect([surah, (item.detail ?? "").length <= PAGE_WIDGET_DETAIL_MAX]).toEqual([surah, true]);
          }
          expect(() => serializePageWidgetTimeline(timeline)).not.toThrow();
        }
      }
    }
    expect(english).toContain("Surah The Rivalry in World Increase");
  });

  it("rejects what the Kotlin parser rejects", () => {
    const page = build({ days: done("2026-11-11", "2026-11-22") }).page!;
    const bad = (change: (copy: Record<string, unknown>) => void) => {
      const copy = JSON.parse(JSON.stringify(page)) as Record<string, unknown>;
      change(copy);
      return () => serializePageWidgetTimeline(copy as unknown as PageWidgetTimeline);
    };
    expect(bad((copy) => (copy.version = 2))).toThrow(WidgetTimelineError);
    expect(bad((copy) => ((copy.entries as Record<string, unknown>[])[0].extra = 1))).toThrow(WidgetTimelineError);
    expect(bad((copy) => ((copy.entries as Record<string, unknown>[])[0].title = "x".repeat(65)))).toThrow(
      WidgetTimelineError,
    );
    expect(bad((copy) => ((copy.entries as Record<string, unknown>[])[0].tap = "kahf"))).toThrow(WidgetTimelineError);
    expect(bad((copy) => (copy.direction = "rtl"))).toThrow(WidgetTimelineError);
    expect(bad((copy) => ((copy.entries as Record<string, unknown>[])[0].startsAt = page.generatedAt + 1))).toThrow(
      WidgetTimelineError,
    );
  });

  it("matches the Kotlin page contract", () => {
    const kotlin = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/anonymous/hafiz/widget/WidgetTimeline.kt"),
      "utf8",
    );
    expect(kotlin).toContain(`const val VERSION = ${PAGE_WIDGET_VERSION}`);
    expect(kotlin).toContain(`const val TITLE_MAX = ${PAGE_WIDGET_TITLE_MAX}`);
    expect(kotlin).toContain(`const val DETAIL_MAX = ${PAGE_WIDGET_DETAIL_MAX}`);
    const keys = /private val ENTRY_KEYS = setOf\("startsAt", "title", "detail", "contentDescription", "tap"\)/;
    expect(kotlin).toMatch(keys);
    const page = build({ days: done("2026-11-11", "2026-11-22") }).page!;
    expect(Object.keys(page.entries[0]).sort()).toEqual(["contentDescription", "detail", "startsAt", "tap", "title"]);
  });

  it("opens what the Zayt widget opens at the same minute of an open day", () => {
    const now = at(D, 9);
    const { main, page } = build({ days: done("2026-11-11", "2026-11-22"), now });
    expect(entryAt(main, now).tap).toBe(pageAt(page!, now).tap);
  });
});
