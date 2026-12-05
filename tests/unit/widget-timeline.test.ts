import fs from "node:fs";
import path from "node:path";
import { engagementTimes } from "@/lib/engagement/clock";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { engagementClockOf } from "@/lib/notifications/planner";
import { serializeWidgetTimeline, utf8Length } from "@/lib/widget/schema";
import {
  buildWidgetTimeline,
  buildWidgetTimelineWithPicks,
  selectWidgetEntry,
  WIDGET_NOTIFICATION_CLEARANCE_MS,
} from "@/lib/widget/timeline";
import { WIDGET_POSE_SETS } from "@/lib/widget/copy";
import {
  WIDGET_MAX_BYTES,
  WIDGET_MAX_DAY_ENTRIES,
  WIDGET_MAX_ENTRIES,
  WIDGET_MAX_SPAN_MS,
  type WidgetEntry,
  type WidgetTimeline,
} from "@/lib/widget/types";
import { buildCase, LANGUAGES, loadFixtures, type Case } from "../jest/engagement-lifecycle";
import {
  at,
  CLOCK,
  D,
  days,
  entryAt,
  entryTexts,
  FRIDAY,
  pagePlan,
  prayerTimes,
  widgetInput,
  type WidgetOptions,
} from "../jest/widget-input";

const FIXTURES = path.resolve(__dirname, "../fixtures/widget");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const fixtures = loadFixtures();
const cases = new Map<string, Case>();
function caseOf(id: string): Case {
  let c = cases.get(id);
  if (!c) {
    const fixture = fixtures.find((candidate) => candidate.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    c = buildCase(fixture);
    cases.set(id, c);
  }
  return c;
}

/** Spec 7.3: Monday 09:00 in Asia/Riyadh, a 12-day streak, a page plan with 3 pages left, one grace day held. */
function exampleInput(): WidgetOptions {
  return {
    days: [
      ...days("done", "2026-11-11", "2026-11-14"),
      ...days("grace", "2026-11-15", "2026-11-15"),
      ...days("done", "2026-11-16", "2026-11-22"),
    ],
    plan: pagePlan(),
  };
}

const build = (options: WidgetOptions = {}) => buildWidgetTimeline(widgetInput(options));

/** The entries that show on a date. */
function entriesOn(timeline: WidgetTimeline, date: LocalDate): WidgetEntry[] {
  return timeline.entries.filter((entry, index) => {
    const next = timeline.entries[index + 1]?.startsAt ?? timeline.expiresAt;
    return next > CLOCK.at(date, 0).getTime() && entry.startsAt < CLOCK.at(addDays(date, 1), 0).getTime();
  });
}

describe("widget timeline example (spec 7.3, engagement 4)", () => {
  it("matches the checked-in fixture byte for byte", () => {
    const timeline = build(exampleInput());
    // UPDATE_WIDGET_FIXTURE=1 rewrites the fixture after a deliberate copy or schema change, and the
    // two invalid fixtures from it, each with only the fault it is named for.
    if (process.env.UPDATE_WIDGET_FIXTURE) {
      const write = (name: string, value: unknown) =>
        fs.writeFileSync(path.join(FIXTURES, name), `${JSON.stringify(value, null, 2)}\n`);
      write("timeline-v5-valid.json", timeline);
      const entries = timeline.entries.map((entry) => ({ ...entry }));
      [entries[1].startsAt, entries[2].startsAt] = [entries[2].startsAt, entries[1].startsAt];
      write("timeline-v5-invalid-order.json", { ...timeline, entries });
      write("timeline-v5-invalid-version.json", { ...timeline, version: 4 });
    }
    const fixture = fs.readFileSync(path.join(FIXTURES, "timeline-v5-valid.json"), "utf8");
    expect(fixture).toBe(`${JSON.stringify(timeline, null, 2)}\n`);
    expect(serializeWidgetTimeline(timeline)).toBe(JSON.stringify(JSON.parse(fixture)));
  });

  it("is a version 5 timeline whose open day climbs calm, steady, then rests at R_day", () => {
    const timeline = build(exampleInput());
    expect(timeline).toMatchObject({ version: 5, timeZone: "Asia/Riyadh", language: "en", direction: "ltr" });
    const today = entriesOn(timeline, D).map((entry) => [entry.state, entry.level]);
    expect(today[0]).toEqual(["open_day", "calm"]);
    expect(today).toContainEqual(["open_day", "steady"]);
    expect(today.at(-1)).toEqual(["rest", "rest"]);
    // The midnight sky takes the seated pose that carries its own light (4.4 rest set).
    expect(entryAt(timeline, at(D, 23, 30))).toMatchObject({ state: "rest", pose: "sit_halo", scene: "midnight" });
  });
});

describe("engagement 4.3 levels by evening kind", () => {
  it("is eager from min(V, R_day - 2 h) on stake evening kinds only, in every fixture", () => {
    for (const fixture of fixtures) {
      const c = caseOf(fixture.id);
      const kind = c.oracle.eveningKind;
      const stakeKind = kind === "streakStake" || kind === "graceStake";
      const times = engagementTimes(engagementClockOf(c.planner), c.today);
      const eagerStart = Math.min(times.eveningAt?.getTime() ?? Infinity, times.sleepDayAt.getTime() - 2 * HOUR);
      for (const language of LANGUAGES) {
        for (const entry of c.widgetToday[language]) {
          if (entry.level !== "eager") continue;
          const where = `${fixture.id} ${language} ${new Date(entry.startsAt).toISOString()}`;
          expect([where, stakeKind || entry.state === "make_up"]).toEqual([where, true]);
          if (entry.state !== "make_up")
            expect([where, entry.startsAt >= Math.min(eagerStart, c.now.getTime())]).toEqual([where, true]);
        }
      }
      // On a stake evening the widget is eager from the eager start until R_day - 1 h.
      if (stakeKind && c.now.getTime() < eagerStart && eagerStart < times.sleepDayAt.getTime() - HOUR) {
        const entry = c.widgetAt("en", new Date(eagerStart))!;
        expect([fixture.id, entry.level, entry.state]).toEqual([fixture.id, "eager", "open_evening"]);
      }
    }
  });

  it("never passes steady for a child, with the streak hidden or with Show today's deadline off", () => {
    for (const fixture of fixtures) {
      const c = caseOf(fixture.id);
      const capped = fixture.profile === "child" || fixture.showStreak === false;
      if (!capped) continue;
      for (const entry of c.widget.en.entries) {
        expect([fixture.id, entry.level === "eager" || entry.level === "last"]).toEqual([fixture.id, false]);
      }
    }
    const stake = { days: days("done", "2026-09-01", "2026-11-22"), now: at(D, 15) };
    const escalated = (timeline: WidgetTimeline) =>
      entriesOn(timeline, D).filter((entry) => entry.level === "eager" || entry.level === "last");
    expect(escalated(build(stake)).length).toBeGreaterThan(0);
    expect(escalated(build({ ...stake, profile: "child", sleepMinutes: 20 * 60 + 30 }))).toEqual([]);
    expect(escalated(build({ ...stake, showDeadline: false }))).toEqual([]);
    expect(escalated(build({ ...stake, calmEvenings: true }))).toEqual([]);
    expect(escalated(build({ ...stake, showStreak: false }))).toEqual([]);
    // WP-23: a study arm that calms this date keeps it steady; one that calms another date does not.
    expect(escalated(build({ ...stake, calmEveningsOn: (date) => date === D }))).toEqual([]);
    expect(escalated(build({ ...stake, calmEveningsOn: (date) => date !== D })).length).toBeGreaterThan(0);
  });

  it("rests at R_day: Zayt sits, nothing escalates, and the line gives tomorrow's make-up time", () => {
    const timeline = build({ days: days("done", "2026-09-01", "2026-11-22"), now: at(D, 15) });
    const rest = entryAt(timeline, at(D, 23));
    expect(rest).toMatchObject({ state: "rest", level: "rest", pose: "sit_halo", scene: "midnight", flame: "unlit" });
    expect(entryAt(timeline, at(D, 23, 59))).toEqual(rest);
    expect(timeline.entries.find((entry) => entry.startsAt === at(D, 23).getTime())).toBeDefined();
  });

  it("keeps the last hour still: native plays no loop at level last", () => {
    // Native draws `last` with ImageView layers only (widget-resources.test.ts checks the player).
    const zayt = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/anonymous/hafiz/widget/WidgetZayt.kt"),
      "utf8",
    );
    expect(zayt).toContain('"last" -> when (pose) {');
    const timeline = build({ days: days("done", "2026-09-01", "2026-11-22"), now: at(D, 15) });
    const last = entriesOn(timeline, D).filter((entry) => entry.level === "last");
    expect(last.length).toBeGreaterThan(0);
    for (const entry of last) expect(entry.state).toBe("open_evening");
  });

  it("gives a grace-stake evening the grace lines, eager and still in its last hour (4.3, D-33)", () => {
    const c = caseOf("probe-at-risk-1900");
    expect(c.oracle.eveningKind).toBe("graceStake");
    const last = c.widgetAt("en", new Date(c.oracle.Rday.getTime() - 30 * MINUTE))!;
    expect(last).toMatchObject({ state: "open_evening", level: "last", flame: "glow", lineKey: true });
    expect(WIDGET_POSE_SETS.eager).toContain(last.pose);
  });

  it("never lowers the lamp tier in any fixture or language", () => {
    for (const fixture of fixtures) {
      for (const language of LANGUAGES) {
        const tiers = caseOf(fixture.id).widget[language].entries.map((entry) => entry.tier);
        expect([fixture.id, tiers.every((tier, index) => index === 0 || tier >= tiers[index - 1])]).toEqual([
          fixture.id,
          true,
        ]);
      }
    }
  });
});

describe("engagement 4.3 change points", () => {
  it("has no hourly points: an open day changes only at its named instants", () => {
    const timeline = build({ days: days("done", "2026-11-11", "2026-11-22"), now: at(D, 0, 5) });
    const allowed = new Set(
      [
        at(D, 0, 5), // now
        at(D, 6), // A and W
        at(D, 12), // noon
        at(D, 12, 30), // C
        at(D, 18), // R_day - 5 h
        at(D, 21), // V and the eager start
        at(D, 22), // R_day - 1 h
        at(D, 23), // R_day
        at(D, 9, 30), // C - 3 h
        at(D, 11, 30), // C - 1 h
      ].map((instant) => instant.getTime()),
    );
    for (const entry of entriesOn(timeline, D)) {
      if (entry.startsAt < at(D, 0, 5).getTime()) continue;
      expect([new Date(entry.startsAt).toISOString(), allowed.has(entry.startsAt)]).toEqual([
        new Date(entry.startsAt).toISOString(),
        true,
      ]);
    }
  });

  it("moves a soft change point onto a notification within 10 minutes, never a midnight or a cutoff", () => {
    const options: WidgetOptions = { days: days("done", "2026-09-01", "2026-11-22"), now: at(D, 15) };
    const plain = build(options);
    const notifications = [at(D, 17, 55), at(D, 21, 4), at(D, 21, 56), at(D, 23, 55), at(addDays(D, 1), 12, 35)].map(
      (instant) => instant.getTime(),
    );
    const moved = build({ ...options, notificationTimes: notifications });
    const starts = moved.entries.map((entry) => entry.startsAt);
    // R_day - 5 h, V and R_day - 1 h move onto the reminders; their states are the ones due then.
    expect(starts).toEqual(expect.arrayContaining(notifications.slice(0, 3)));
    expect(starts).not.toContain(at(D, 18).getTime());
    expect(entryAt(moved, at(D, 21, 56))).toMatchObject({ level: "last" });
    expect(entryAt(plain, at(D, 22))).toMatchObject({ level: "last" });
    // Midnight and the make-up cutoff keep their time.
    expect(starts).toContain(at(addDays(D, 1), 0).getTime());
    for (const entry of moved.entries) {
      const near = notifications.filter(
        (instant) =>
          instant !== entry.startsAt && Math.abs(instant - entry.startsAt) <= WIDGET_NOTIFICATION_CLEARANCE_MS,
      );
      const hard =
        entry.startsAt === moved.generatedAt ||
        CLOCK.minutesOf(new Date(entry.startsAt)) === 0 ||
        (entry.state === "open_day" && CLOCK.minutesOf(new Date(entry.startsAt)) === 12 * 60 + 30);
      expect([new Date(entry.startsAt).toISOString(), near.length === 0 || hard]).toEqual([
        new Date(entry.startsAt).toISOString(),
        true,
      ]);
    }
  });

  it("ends al-Kahf at Maghrib on Fridays, opening the Mushaf at 18:1", () => {
    const options: WidgetOptions = {
      days: days("done", "2026-11-11", addDays(FRIDAY, -1)),
      now: at(FRIDAY, 7),
      prayers: prayerTimes,
      kahf: true,
    };
    const timeline = build(options);
    const maghrib = prayerTimes(FRIDAY).maghrib;
    const morning = entryAt(timeline, at(FRIDAY, 8));
    // The Mushaf tap and its label apply only where the line shows (4.6); a size that hides the line
    // keeps today's wird tap and label.
    expect(morning).toMatchObject({ line: "Friday: al-Kahf", tap: "wird", lineTap: "kahf", lineKey: true });
    expect(morning.contentDescription).toMatch(/Double tap to open today's wird\.$/);
    expect(morning.lineDescription).toMatch(/^Friday: al-Kahf\. .*Double tap to open Surah al-Kahf\.$/);
    expect(entryAt(timeline, new Date(maghrib.getTime() - MINUTE)).lineTap).toBe("kahf");
    expect(entryAt(timeline, maghrib)).toMatchObject({ tap: "wird", lineTap: null, lineDescription: null });
    expect(entryAt(timeline, maghrib).line).not.toBe("Friday: al-Kahf");
    // Not opted in, or not a Friday: no al-Kahf line.
    expect(entryAt(build({ ...options, kahf: false }), at(FRIDAY, 8)).line).not.toBe("Friday: al-Kahf");
    expect(entryAt(timeline, at(addDays(FRIDAY, 1), 8)).line).not.toBe("Friday: al-Kahf");
  });

  it("shows a waiting Later reminder's time on today's open entries until it comes", () => {
    const timeline = build({
      days: days("done", "2026-11-11", "2026-11-22"),
      now: at(D, 15),
      later: { at: at(D, 16, 30), localDate: D },
    });
    const before = entryAt(timeline, at(D, 15));
    expect(before.later).toBe("Later: 4:30\u00a0PM");
    expect(before.contentDescription).toContain("Later: 4:30\u00a0PM");
    expect(timeline.entries.map((entry) => entry.startsAt)).toContain(at(D, 16, 30).getTime());
    expect(entryAt(timeline, at(D, 16, 30)).later).toBeNull();
    // A done day has no Later.
    const done = build({
      days: days("done", "2026-11-11", D),
      now: at(D, 15),
      later: { at: at(D, 16, 30), localDate: D },
    });
    expect(entryAt(done, at(D, 15)).later).toBeNull();
  });

  it("offers the Later chip in the steady and eager levels of an open day, and never while a Later waits (2.8.1, 4.5)", () => {
    const open = { days: days("done", "2026-11-11", "2026-11-22"), laterChip: true };
    const timeline = build({ ...open, now: at(D, 7) });
    const today = entriesOn(timeline, D);
    for (const entry of today) {
      const offered = (entry.level === "steady" || entry.level === "eager") && entry.state === "open_day";
      expect([entry.level, entry.state, entry.laterChip]).toEqual([entry.level, entry.state, offered ? "Later" : null]);
    }
    expect(today.some((entry) => entry.laterChip === "Later")).toBe(true);
    // Calm mornings, the rest phase and a done day have none.
    expect(today.filter((entry) => entry.level === "calm" || entry.level === "rest").every((entry) => entry.laterChip === null)).toBe(true);
    const done = build({ days: days("done", "2026-11-11", D), laterChip: true, now: at(D, 15) });
    expect(entriesOn(done, D).every((entry) => entry.laterChip === null)).toBe(true);
    // A Later already waiting today takes the chip's place with its time.
    const waiting = build({ ...open, now: at(D, 15), later: { at: at(D, 18), localDate: D } });
    expect(entriesOn(waiting, D).every((entry) => entry.laterChip === null)).toBe(true);
    // Its visible result is a clock time, so Show numbers off has no chip; nor does a build without the input.
    expect(entriesOn(build({ ...open, now: at(D, 15), showNumbers: false }), D).every((entry) => entry.laterChip === null)).toBe(true);
    expect(entriesOn(build({ days: open.days, now: at(D, 15) }), D).every((entry) => entry.laterChip === null)).toBe(true);
    // Arabic labels it in Arabic.
    const arabic = entriesOn(build({ ...open, now: at(D, 15), language: "ar" }), D);
    expect(arabic.some((entry) => entry.laterChip === "لاحقًا")).toBe(true);
  });

  it("uses today's plan facts until more review comes due, and only for page plans", () => {
    const base = { days: days("done", "2026-11-11", "2026-11-22"), now: at(D, 9) };
    const timeline = build({ ...base, plan: { ...pagePlan(), moreDueAt: at(D, 14) } });
    expect(entryAt(timeline, at(D, 9)).note).toBe("Plan 3 pages; minimum 1 page");
    expect(entryAt(timeline, at(D, 14)).note).not.toBe("Plan 3 pages; minimum 1 page");
    const ayah = build({ ...base, plan: { ...pagePlan(), plan: "ayah" } });
    expect(entryAt(ayah, at(D, 9)).note).not.toMatch(/Plan/);
  });
});

describe("engagement 4.3 budget", () => {
  /** 4.3's worst week: Arabic, Friday al-Kahf, a 9,999-day history, a reminder by every point, a Later and more review today. */
  function worstWeek(language: "en" | "ar") {
    const notifications: number[] = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const date = addDays(D, offset);
      for (const minutes of [
        5 * 60 + 35,
        9 * 60 + 25,
        11 * 60 + 25,
        12 * 60 + 5,
        17 * 60 + 55,
        20 * 60 + 55,
        21 * 60 + 55,
        22 * 60 + 30,
      ]) {
        notifications.push(CLOCK.at(date, minutes).getTime());
      }
    }
    return buildWidgetTimelineWithPicks(
      widgetInput({
        days: days("done", "1999-03-01", "2026-11-21"),
        now: at(D, 0, 30),
        language,
        kahf: true,
        prayers: prayerTimes,
        anchor: { kind: "prayer", prayer: "fajr", offsetMinutes: 20 },
        notificationTimes: notifications,
        later: { at: at(D, 16), localDate: D },
        plan: { ...pagePlan(D, 604), moreDueAt: at(D, 14) },
        minimum: { pages: 0.25, minutes: 5 },
      }),
    ).timeline;
  }

  it("keeps the worst week within 8 entries a day, 64 in all and 65,536 bytes, valid on both sides", () => {
    for (const language of LANGUAGES) {
      const timeline = worstWeek(language);
      expect(timeline.entries.length).toBeLessThanOrEqual(WIDGET_MAX_ENTRIES);
      expect(utf8Length(JSON.stringify(timeline))).toBeLessThanOrEqual(WIDGET_MAX_BYTES);
      expect(timeline.expiresAt - timeline.generatedAt).toBeLessThanOrEqual(WIDGET_MAX_SPAN_MS);
      for (let offset = 0; offset < 7; offset += 1) {
        const date = addDays(D, offset);
        const starting = timeline.entries.filter((entry) => CLOCK.dateOf(new Date(entry.startsAt)) === date);
        expect([language, date, starting.length <= WIDGET_MAX_DAY_ENTRIES]).toEqual([language, date, true]);
      }
      // The week still reaches its seventh day: the budget dropped cosmetic changes, not days.
      expect(timeline.expiresAt).toBe(CLOCK.at(addDays(D, 7), 0).getTime());
      expect(() => serializeWidgetTimeline(timeline)).not.toThrow();
    }
  });

  it("stays within the limits for every lifecycle fixture in both languages", () => {
    for (const fixture of fixtures) {
      for (const language of LANGUAGES) {
        const timeline = caseOf(fixture.id).widget[language];
        expect(() => serializeWidgetTimeline(timeline)).not.toThrow();
        const perDay = new Map<string, number>();
        for (const entry of timeline.entries) {
          const date = caseOf(fixture.id).clock.dateOf(new Date(entry.startsAt));
          perDay.set(date, (perDay.get(date) ?? 0) + 1);
        }
        expect([fixture.id, Math.max(...perDay.values()) <= WIDGET_MAX_DAY_ENTRIES]).toEqual([fixture.id, true]);
      }
    }
  });
});

describe("engagement 3.9 and D-10 stored picks", () => {
  it("keeps a stored line while it is still eligible, and returns the lines it chose", () => {
    const input = widgetInput({ days: days("done", "2026-11-11", "2026-11-22"), now: at(D, 9) });
    const first = buildWidgetTimelineWithPicks(input);
    expect(first.picks.length).toBeGreaterThan(0);
    const calm = first.picks.find((pick) => pick.date === D && pick.slot === "steady")!;
    // A replan with the same picks keeps every word.
    const picks = new Map(first.picks.map((pick) => [`${pick.date}|${pick.slot}`, pick.key]));
    expect(buildWidgetTimeline({ ...input, picks })).toEqual(first.timeline);
    // A stored pick wins over the day's variant.
    const other = calm.key === "w.steady.z3" ? "w.steady.z5" : "w.steady.z3";
    const stored = buildWidgetTimeline({ ...input, picks: new Map([[`${D}|steady`, other]]) });
    expect(entryAt(stored, at(D, 9)).line).toBe(
      other === "w.steady.z3" ? "Today's drop: 1\u00a0page" : "Slick: 1\u00a0page",
    );
    // A stored key that is not in the family's pool is ignored.
    const foreign = buildWidgetTimeline({ ...input, picks: new Map([[`${D}|steady`, "w.done.z1"]]) });
    expect(entryAt(foreign, at(D, 9)).line).toBe(entryAt(first.timeline, at(D, 9)).line);
  });

  it("keeps one step line from the calm morning into the steady afternoon, and through a replan", () => {
    const date: LocalDate = "2026-11-29";
    const input = widgetInput({ days: days("done", "2026-11-17", "2026-11-28"), now: at(date, 8) });
    const first = buildWidgetTimelineWithPicks(input);
    const morning = entryAt(first.timeline, at(date, 9));
    const afternoon = entryAt(first.timeline, at(date, 19));
    expect([morning.level, afternoon.level]).toEqual(["calm", "steady"]);
    expect(morning.line).toMatch(/1\u00a0page/);
    expect(afternoon.line).toBe(morning.line);
    const picks = new Map(first.picks.map((pick) => [`${pick.date}|${pick.slot}`, pick.key]));
    const replan = buildWidgetTimeline({ ...input, now: at(date, 9), picks });
    expect(entryAt(replan, at(date, 19)).line).toBe(morning.line);
  });
});

describe("engagement 3.9 line variety on the widget (WP-10)", () => {
  it("never shows a family's line on two dates within 10 days while another fits, in one build and across builds", () => {
    const input = widgetInput({ days: days("done", "2026-11-11", "2026-11-22"), now: at(D, 9) });
    const first = buildWidgetTimelineWithPicks(input);
    const keysBySlot = new Map<string, string[]>();
    for (const pick of first.picks) keysBySlot.set(pick.slot, [...(keysBySlot.get(pick.slot) ?? []), pick.key]);
    // A family with one fitting line (w.near, w.makeup, the rest line with tomorrow's cutoff) keeps it;
    // any family that offered a second line never repeats one within the build's 7 days.
    for (const [slot, keys] of keysBySlot) {
      if (new Set(keys).size === 1) continue;
      expect({ slot, repeats: keys.length - new Set(keys).size }).toEqual({ slot, repeats: 0 });
    }
    expect(new Set(keysBySlot.get("steady")).size).toBe(keysBySlot.get("steady")!.length);
    expect(keysBySlot.get("steady")!.length).toBeGreaterThan(2);
    // The next build, with every line of this one published on the dates before, picks around them.
    const shown = first.picks.map((pick) => ({ key: pick.key, date: addDays(pick.date, -7) }));
    const next = buildWidgetTimelineWithPicks({ ...input, shown });
    const published = new Set(first.picks.filter((pick) => pick.slot === "steady").map((pick) => pick.key));
    const steady = next.picks.find((pick) => pick.date === D && pick.slot === "steady")!;
    expect(published.has(steady.key)).toBe(false);
    expect(entryAt(next.timeline, at(D, 9)).line).not.toBe(entryAt(first.timeline, at(D, 9)).line);
  });
});

describe("engagement 3.9 afternoon lines after an `am` morning line (WP-10)", () => {
  // An 8-day streak done by 07:00 on D: the done family all day, with no milestone eve.
  const doneInput = (now: Date, through: LocalDate = D) =>
    widgetInput({ days: days("done", "2026-11-16", through), now, showZayt: true });
  const AM_LINE = "w.done.z12";

  it("stores the afternoon line in its own slot beside the morning one, from a morning or an afternoon build", () => {
    const morning = buildWidgetTimelineWithPicks({ ...doneInput(at(D, 7)), picks: new Map([[`${D}|done`, AM_LINE]]) });
    const before = entryAt(morning.timeline, at(D, 9)).line;
    const after = entryAt(morning.timeline, at(D, 15)).line;
    expect(after).not.toBe(before);
    const today = morning.picks.filter((pick) => pick.date === D);
    expect(today.find((pick) => pick.slot === "done")?.key).toBe(AM_LINE);
    const pm = today.find((pick) => pick.slot === "done:pm")!;
    expect(pm.key).not.toBe(AM_LINE);

    // An afternoon build finds the same line and never stores it over the morning's.
    const noon = buildWidgetTimelineWithPicks({ ...doneInput(at(D, 14)), picks: new Map([[`${D}|done`, AM_LINE]]) });
    const noonToday = noon.picks.filter((pick) => pick.date === D);
    expect(noonToday.filter((pick) => pick.slot === "done")).toEqual([]);
    expect(noonToday.find((pick) => pick.slot === "done:pm")?.key).toBe(pm.key);
    expect(entryAt(noon.timeline, at(D, 15)).line).toBe(after);
  });

  it("keeps a stored afternoon line on a replan, and counts it as shown on the next day", () => {
    const morning = buildWidgetTimelineWithPicks({ ...doneInput(at(D, 7)), picks: new Map([[`${D}|done`, AM_LINE]]) });
    const pm = morning.picks.find((pick) => pick.date === D && pick.slot === "done:pm")!;
    const other = pm.key === "w.done.z5" ? "w.done.z6" : "w.done.z5";
    const replan = buildWidgetTimelineWithPicks({
      ...doneInput(at(D, 14)),
      picks: new Map([
        [`${D}|done`, AM_LINE],
        [`${D}|done:pm`, other],
      ]),
    });
    expect(replan.picks.filter((pick) => pick.date === D && pick.slot.startsWith("done"))).toEqual([
      { date: D, slot: "done:pm", key: other },
    ]);

    // The next day, with both of D's lines published, picks neither of them.
    const next = addDays(D, 1);
    const shown = morning.picks.map((pick) => ({ key: pick.key, date: pick.date }));
    const nextDay = buildWidgetTimelineWithPicks({ ...doneInput(at(next, 7), next), shown });
    const nextDone = nextDay.picks.filter((pick) => pick.date === next && pick.slot.startsWith("done"));
    expect(nextDone.length).toBeGreaterThan(0);
    for (const pick of nextDone) expect([AM_LINE, pm.key]).not.toContain(pick.key);
  });
});

describe("buildWidgetTimeline basics", () => {
  it("runs out at local midnight 7 days ahead, and goes neutral in another zone or before its first entry", () => {
    const timeline = build({ days: days("done", "2026-11-11", "2026-11-22") });
    expect(timeline.expiresAt).toBe(CLOCK.at(addDays(D, 7), 0).getTime());
    expect(selectWidgetEntry(timeline, at(D, 10).getTime(), false)).toEqual({ kind: "neutral", reason: "zone" });
    expect(selectWidgetEntry(timeline, at(D, 8).getTime(), true)).toEqual({ kind: "neutral", reason: "early" });
    expect(selectWidgetEntry(timeline, timeline.expiresAt, true)).toEqual({ kind: "neutral", reason: "expired" });
  });

  it("writes Arabic right to left with Arabic-Indic digits only", () => {
    const timeline = build({ days: days("done", "2026-11-11", "2026-11-22"), language: "ar", plan: pagePlan() });
    expect(timeline.direction).toBe("rtl");
    for (const entry of timeline.entries) {
      for (const text of entryTexts(entry)) expect([text, /[0-9]/.test(text)]).toEqual([text, false]);
    }
  });

  it("leaves out Zayt and every figure when those settings are off", () => {
    const timeline = build({
      days: days("done", "2026-11-11", "2026-11-22"),
      showZayt: false,
      showNumbers: false,
      plan: pagePlan(),
      later: { at: at(D, 16), localDate: D },
    });
    // The Later reminder's clock time is a figure too, so it stays off the widget (8.7).
    expect(entryAt(timeline, at(D, 10)).later).toBeNull();
    for (const entry of timeline.entries) {
      expect(entry.pose).toBeNull();
      expect(entry.count).toBeNull();
      // The earn-back path names the way back (8.2.9), a rule's figure, not the user's.
      if (entry.state.startsWith("earn_back")) continue;
      for (const text of entryTexts(entry)) expect([text, /\d/.test(text)]).toEqual([text, false]);
    }
  });

  it("names each entry date's own minimum, so the dates after a lighter week name the saved one (LR-6)", () => {
    const lighter = { minimum: { pages: 0.5, minutes: 3 }, until: addDays(D, 1), previous: { pages: 1, minutes: 5 } };
    const timeline = build({
      days: days("done", "2026-11-11", "2026-11-22"),
      plan: pagePlan(),
      minimum: { pages: 1, minutes: 5 },
      lighter,
    });
    // Numbers keep their word with a no-break space, so the texts are read with plain spaces.
    const textsOn = (date: LocalDate) => entriesOn(timeline, date).flatMap(entryTexts).join(" | ").replace(/\u00a0/g, " ");
    expect(textsOn(D)).toContain("half a page");
    expect(textsOn(addDays(D, 1))).toContain("half a page");
    for (let offset = 2; offset < 7; offset += 1) expect(textsOn(addDays(D, offset))).not.toContain("half a page");
    expect(textsOn(addDays(D, 2))).toContain(": 1 page");
  });

  it("counts the lifetime note from every stored day, past the projection's 30-day summary", () => {
    const timeline = build({ days: days("done", "2026-05-08", "2026-11-22") });
    expect(entryAt(timeline, at(D, 9)).note).toBe("199 wird days so far");
  });
});
