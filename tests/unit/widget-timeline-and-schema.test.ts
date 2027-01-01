import fs from "node:fs";
import path from "node:path";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { GROVE_MINUTES, WIDGET_POSE_SETS } from "@/lib/widget/copy";
import { serializeWidgetTimeline, utf8Length, WidgetTimelineError, widgetTimelineSchema } from "@/lib/widget/schema";
import {
  buildWidgetTimeline,
  buildWidgetTimelineWithPicks,
  selectWidgetEntry,
  WIDGET_NOTIFICATION_CLEARANCE_MS,
} from "@/lib/widget/timeline";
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
const VALID_FIXTURE = path.join(FIXTURES, "timeline-v7-valid.json");
const MINUTE = 60_000;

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

const exampleInput = (): WidgetOptions => ({
  days: [
    ...days("done", "2026-11-11", "2026-11-14"),
    ...days("grace", "2026-11-15", "2026-11-15"),
    ...days("done", "2026-11-16", "2026-11-22"),
  ],
  plan: pagePlan(),
});
const build = (options: WidgetOptions = {}) => buildWidgetTimeline(widgetInput(options));
const entriesOn = (timeline: WidgetTimeline, date: LocalDate) =>
  timeline.entries.filter((entry, index) => {
    const next = timeline.entries[index + 1]?.startsAt ?? timeline.expiresAt;
    return next > CLOCK.at(date, 0).getTime() && entry.startsAt < CLOCK.at(addDays(date, 1), 0).getTime();
  });

describe("widget timeline fixture & schema validation (spec 7.3, 7.4)", () => {
  type Mutable<T> = { -readonly [K in keyof T]: T[K] };
  type MutableTimeline = Mutable<Omit<WidgetTimeline, "entries">> & { entries: Mutable<WidgetEntry>[] };

  const valid = () => JSON.parse(fs.readFileSync(VALID_FIXTURE, "utf8")) as WidgetTimeline;
  const variant = (change: (timeline: MutableTimeline & Record<string, unknown>) => void): unknown => {
    const copy = JSON.parse(JSON.stringify(valid())) as MutableTimeline & Record<string, unknown>;
    change(copy);
    return copy;
  };
  const accepts = (value: unknown) => widgetTimelineSchema.safeParse(value).success;

  it("matches the valid fixture byte-for-byte, round-trips serialization, and climbs calm -> steady -> rest", () => {
    const timeline = build(exampleInput());
    if (process.env.UPDATE_WIDGET_FIXTURE) fs.writeFileSync(VALID_FIXTURE, `${JSON.stringify(timeline, null, 2)}\n`);
    const fixture = fs.readFileSync(VALID_FIXTURE, "utf8");
    expect(fixture).toBe(`${JSON.stringify(timeline, null, 2)}\n`);
    expect(serializeWidgetTimeline(timeline)).toBe(JSON.stringify(JSON.parse(fixture)));
    expect(accepts(valid())).toBe(true);
    expect(JSON.parse(serializeWidgetTimeline(valid()))).toEqual(valid());

    expect(timeline).toMatchObject({ version: 7, timeZone: "Asia/Riyadh", language: "en", direction: "ltr" });
    const today = entriesOn(timeline, D).map((e) => [e.state, e.level]);
    expect(today[0]).toEqual(["open_day", "calm"]);
    expect(today).toContainEqual(["open_day", "steady"]);
    expect(today.at(-1)).toEqual(["rest", "rest"]);
    expect(entryAt(timeline, at(D, 23, 30))).toMatchObject({ state: "rest", pose: "sit_halo", scene: "midnight" });
  });

  const invalidCases: [string, (t: MutableTimeline & Record<string, unknown>) => void][] = [
    ["version 1", (t) => Object.assign(t, { version: 1 })],
    ["version 2", (t) => Object.assign(t, { version: 2 })],
    ["version 3", (t) => Object.assign(t, { version: 3 })],
    ["version 4", (t) => Object.assign(t, { version: 4 })],
    ["version 5 may show a deadline face to a child", (t) => Object.assign(t, { version: 5 })],
    ["version 6 without daylight hours", (t) => Object.assign(t, { version: 6 })],
    ["too many daylight dates", (t) => Object.assign(t, { daylight: [...t.daylight, ...t.daylight] })],
    ["inverted daylight hours", (t) => Object.assign(t, { daylight: [{...t.daylight[0], sunriseHour: 16, sunsetHour: 9}] })],
    ["out of order dates", (t) => Object.assign(t, { daylight: [...t.daylight].reverse() })],
    ["a month ring past 100", (t) => Object.assign(t.entries[0], { month: { label: "This month: 1 of 2", short: "1 of 2", percent: 101 } })],
    ["a month ring with an unknown key", (t) => Object.assign(t.entries[0], { month: { label: "This month: 1 of 2", short: "1 of 2", percent: 50, extra: 1 } })],
    ["an unknown top-level key", (t) => Object.assign(t, { extra: true })],
    ["an unknown entry key", (t) => Object.assign(t.entries[0], { extra: true })],
    ["no entries", (t) => (t.entries = [])],
    ["65 entries", (t) => { const first = t.entries[0]; t.entries = Array.from({ length: 65 }, (_, i) => ({ ...first, startsAt: t.generatedAt + i * 60_000 })); }],
    ["unsorted startsAt", (t) => ([t.entries[1].startsAt, t.entries[2].startsAt] = [t.entries[2].startsAt, t.entries[1].startsAt])],
    ["a repeated startsAt", (t) => (t.entries[2].startsAt = t.entries[1].startsAt)],
    ["a first entry not at generatedAt", (t) => (t.entries[0].startsAt = t.generatedAt + 1)],
    ["expiresAt not after the last entry", (t) => (t.expiresAt = t.entries[t.entries.length - 1].startsAt)],
    ["a span too long", (t) => (t.expiresAt = t.generatedAt + WIDGET_MAX_SPAN_MS + 1)],
    ["an instant before 2020", (t) => (t.generatedAt = 1_500_000_000_000)],
    ["a fractional instant", (t) => (t.expiresAt = t.expiresAt + 0.5)],
    ["a lower-case color", (t) => (t.colors = { ...t.colors!, surface: "#f8fafc" })],
    ["a short color", (t) => (t.colors = { ...t.colors!, accent: "#0D948" })],
    ["colors with the System theme", (t) => (t.colorMode = "system")],
    ["no colors with a fixed theme", (t) => (t.colors = null)],
    ["a direction that does not match the language", (t) => (t.direction = "rtl")],
    ["neither a count nor a line", (t) => Object.assign(t.entries[0], { count: null, line: null })],
    ["a line of 49 characters", (t) => (t.entries[0].line = "x".repeat(49))],
    ["a control character", (t) => (t.entries[0].line = "line\nbreak")],
    ["a DEL character", (t) => (t.entries[0].note = "note\u007F")],
    ["a time zone with a space", (t) => (t.timeZone = "Asia/Riyadh City")],
    ["an unknown scene", (t) => Object.assign(t.entries[0], { scene: "noon" })],
    ["an unknown pose", (t) => Object.assign(t.entries[0], { pose: "cheer" })],
    ["an unknown flame", (t) => Object.assign(t.entries[0], { flame: "frozen" })],
    ["a tier above 8", (t) => Object.assign(t.entries[0], { tier: 9 })],
    ["an unknown level", (t) => Object.assign(t.entries[0], { level: "panic" })],
    ["a version 2 urgency", (t) => Object.assign(t.entries[0], { urgency: "calm" })],
    ["no level", (t) => delete (t.entries[0] as Record<string, unknown>).level],
    ["a lineKey that is not a boolean", (t) => Object.assign(t.entries[0], { lineKey: "yes" })],
    ["no lineKey", (t) => delete (t.entries[0] as Record<string, unknown>).lineKey],
    ["no later", (t) => delete (t.entries[0] as Record<string, unknown>).later],
    ["a Later of 49 characters", (t) => (t.entries[0].later = "x".repeat(49))],
    ["no laterChip", (t) => delete (t.entries[0] as Record<string, unknown>).laterChip],
    ["a Later chip of 17 characters", (t) => ((t.entries[0] as Record<string, unknown>).laterChip = "x".repeat(17))],
    ["the retired kept state", (t) => Object.assign(t.entries[0], { state: "kept" })],
    ["the retired out flame", (t) => Object.assign(t.entries[0], { flame: "out" })],
    ["a fractional tier", (t) => Object.assign(t.entries[0], { tier: 1.5 })],
    ["a version 1 field", (t) => Object.assign(t.entries[0], { headline: "Today's wird awaits" })],
    ["a week of six days", (t) => (t.entries[0].week = t.entries[0].week.slice(1))],
    ["an unknown day mark", (t) => Object.assign(t.entries[0], { week: t.entries[0].week.map((d) => ({ ...d, mark: "missed" })) })],
    ["an unknown tap", (t) => Object.assign(t.entries[0], { tap: "settings" })],
    ["the al-Kahf tap as the entry's tap", (t) => Object.assign(t.entries[0], { tap: "kahf" })],
    ["an unknown line tap", (t) => Object.assign(t.entries[0], { lineTap: "home", lineDescription: "Open" })],
    ["a line tap without its label", (t) => Object.assign(t.entries[0], { lineTap: "kahf", lineDescription: null })],
    ["a line label without its tap", (t) => Object.assign(t.entries[0], { lineDescription: "Open" })],
    ["a line tap without a line", (t) => Object.assign(t.entries[0], { count: "12", line: null, lineTap: "kahf", lineDescription: "Open" })],
    ["no lineTap", (t) => delete (t.entries[0] as Record<string, unknown>).lineTap],
    ["an unknown state", (t) => Object.assign(t.entries[0], { state: "frozen" })],
  ];

  it("rejects every invalid mutation, accepts valid v4/system variants, enforces 64KB byte cap, and counts UTF-8 bytes", () => {
    for (const [name, change] of invalidCases) {
      const tl = variant(change);
      expect([name, accepts(tl)]).toEqual([name, false]);
      expect(() => serializeWidgetTimeline(tl as WidgetTimeline)).toThrow(WidgetTimelineError);
    }
    for (const change of [
      { state: "day_off", flame: "outline", tap: "home" },
      { state: "rest", level: "rest" },
      { state: "welcome", level: "none", flame: "lit" },
      { state: "open_evening", level: "last", flame: "glow" },
      { lineTap: "kahf", lineDescription: "Friday: al-Kahf. Double tap to open Surah al-Kahf.", lineKey: true },
      { later: "Later: 4:30 PM", tier: 8 },
    ]) {
      expect([change, accepts(variant((t) => Object.assign(t.entries[0], change)))]).toEqual([change, true]);
    }
    expect(accepts(variant((t) => Object.assign(t, { colorMode: "system", colors: null })))).toBe(true);

    const oversized = variant((t) => {
      const first = t.entries[0];
      t.entries = Array.from({ length: 64 }, (_, i) => ({
        ...first,
        startsAt: t.generatedAt + i * 60_000,
        line: "ح".repeat(48),
        note: "ح".repeat(80),
        contentDescription: "ح".repeat(400),
      }));
    }) as WidgetTimeline;
    expect(accepts(oversized)).toBe(true);
    expect(utf8Length(JSON.stringify(oversized))).toBeGreaterThan(WIDGET_MAX_BYTES);
    expect(() => serializeWidgetTimeline(oversized)).toThrow(/too large/);

    expect([utf8Length("a"), utf8Length("ح"), utf8Length("٣"), utf8Length(" "), utf8Length("😀")]).toEqual([1, 2, 2, 3, 4]);
  });
});

describe("engagement 4.3 levels, change points, budget, picks, and basics", () => {
  it.each(["self", "child"] as const)("respects the deadline expression policy for %s without changing reminder text or taps", (profile) => {
    const sleep = profile === "child" ? 20 : 23;
    const history = [...days("done", "2026-11-10", "2026-11-19"), ...days("grace", "2026-11-20", "2026-11-21")];
    const options = { profile, zaytTalks: false, sleepMinutes: sleep * 60, days: [...history, ...days("done", "2026-11-22", "2026-11-22")], now: at(D, 6) };
    const alternate = ["wistful", "startled", "flustered"];
    const faces = ["worried", "anxious", "panicked", ...alternate,
      "droopy", "peeking", "uneasy", "hourglass", "braced", "jolted", "dashing", "frazzled"];
    for (const makeUp of [false, true]) {
      const input = makeUp ? { ...options, days: history } : options;
      const end = makeUp ? at(D, 12, 30) : at(D, sleep);
      const moments = [4, 2, 1].map((h) => new Date(end.getTime() - h * 60 * MINUTE));
      const timeline = build(input);
      const poses = moments.map((t) => entryAt(timeline, t).pose);
      if (profile === "self") expect(poses).toEqual(makeUp ? ["worried", "anxious", "panicked"] : alternate);
      else for (const pose of poses) expect(faces).not.toContain(pose);
      const withoutArt = build({ ...input, showZayt: false });
      for (const t of moments) {
        const { line, tap, flame, level, contentDescription } = entryAt(withoutArt, t);
        expect(entryAt(timeline, t)).toMatchObject({ line, tap, flame, level, contentDescription });
      }
      expect(faces).not.toContain(entryAt(timeline, new Date(moments[0].getTime() - MINUTE)).pose);
      expect(faces).not.toContain(entryAt(timeline, end).pose);
      for (const extra of [{ showZayt: false }, { showDeadline: false }, { calmEvenings: true }, { showStreak: false }]) {
        const capped = build({ ...input, ...extra });
        for (const t of moments) expect(faces).not.toContain(entryAt(capped, t).pose);
      }
    }
    for (const protectedDays of [days("done", "2026-11-11", "2026-11-22"), days("done", "2026-11-11", D)]) {
      const protectedDay = build({ ...options, days: protectedDays });
      for (const e of entriesOn(protectedDay, D)) expect(faces).not.toContain(e.pose);
    }
  });

  it.each(["en", "ar"] as const)("separates grace, an at-risk streak and yesterday in %s", (language) => {
    const history = [...days("done", "2026-11-10", "2026-11-19"), ...days("grace", "2026-11-20", "2026-11-21")];
    const now = at(D, 22, 30);
    const run = [...history, ...days("done", "2026-11-22", "2026-11-22")];
    const grace = build({ language, now, days: days("done", "2026-09-01", "2026-11-22") }).entries[0];
    const risk = build({ language, now, days: run }).entries[0];
    const yesterday = build({ language, now: at(D, 11, 45), days: history }).entries[0];
    expect(grace.line).toMatch(/grace|السماح/i);
    expect(risk.line).toMatch(/streak|سلسل/i);
    expect(yesterday.line).toMatch(/yesterday|الأمس/i);
    for (const entry of [grace, risk, yesterday]) expect(entry.contentDescription).toContain(entry.line);
    expect(yesterday.line).toMatch(/12:30|١٢:٣٠/);
    const hidden = build({ language, now, days: run, showNumbers: false }).entries[0];
    expect(hidden.contentDescription).not.toMatch(/[0-9٠-٩]/);
  });

  it("lets a new learner meet five different moods before any streak and balances a drop on return", () => {
    const fresh = build({ now: at(D, 1), plan: pagePlan() });
    const samples = [4, 8, 13, 19, 23].map(hour => entryAt(fresh, at(D, hour)));
    expect(samples.map(e => e.pose)).toEqual(["bashful", "wave", "curious", "hopeful", "sleepy"]);
    expect(samples.every(e => e.count === null && e.tap === "wird")).toBe(true);
    const back = build({ now: at(D, 9), days: days("done", "2026-11-22", "2026-11-22") });
    expect(back.entries[0].pose).toBe("balance");
  });

  it("switches the ordinary practice pose at local noon without changing the action", () => {
    const t = build({ now: at(D, 8), days: days("done", "2026-11-11", "2026-11-22") });
    const morning = entryAt(t, at(D, 11, 59));
    expect(morning).toMatchObject({ state: "open_day", level: "calm", pose: "rest" });
    expect(entryAt(t, at(D, 12))).toMatchObject({ level: "calm", pose: "wave", tap: morning.tap });
    expect(entryAt(t, at(D, 18)).level).toBe("steady");
  });

  it("advances the first-day and earn-back poses with their level", () => {
    for (const options of [{ plan: pagePlan() }, { days: days("done", "2026-11-08", "2026-11-19") }]) {
      const timeline = build(options);
      const calm = entryAt(timeline, at(D, 14));
      const steady = entryAt(timeline, at(D, 18));
      expect(["begin", "earn_back_open"]).toContain(calm.state);
      expect(steady).toMatchObject({ state: calm.state, level: "steady" });
      if (calm.state === "begin") expect(steady.pose).toBe("hopeful");
      else expect(WIDGET_POSE_SETS.warm).toContain(steady.pose);
      expect(steady.pose).not.toBe(calm.pose);
    }
  });

  it("switches the first-day and completed skies at the earlier of evening and 20:00, even offline", () => {
    const completed = days("done", "2026-11-03", D);
    for (const options of [{ plan: pagePlan() }, { days: completed }, { days: completed, plan: pagePlan() }]) {
      const night = options.days ? "radiant_night" : "night";
      const timeline = build(options);
      expect(entryAt(timeline, at(D, 19, 59)).scene).not.toBe(night);
      expect(entryAt(timeline, at(D, 20)).scene).toBe(night);
      expect(entryAt(build({ ...options, now: at(D, 20, 15) }), at(D, 20, 15)).scene).toBe(night);
      expect(entryAt(build({ ...options, sleepMinutes: 21 * 60 + 30 }), at(D, 19, 30)).scene).toBe(night);
    }
    // The visual cutoff cannot bring a reminder, escalation or milestone countdown forward.
    const open = build(exampleInput());
    const before = entryAt(open, at(D, 19, 59));
    expect(entryAt(open, at(D, 20))).toMatchObject({
      scene: "night",
      line: before.line,
      level: before.level,
      flame: before.flame,
      tap: before.tap,
    });
  });

  it("enforces eager/last escalation rules, caps, rest at R_day, and grace-stake last hour", () => {
    const stake = { days: days("done", "2026-09-01", "2026-11-22"), now: at(D, 15) };
    const escalated = (tl: WidgetTimeline) => entriesOn(tl, D).filter((e) => e.level === "eager" || e.level === "last");
    const stakeTl = build(stake);
    expect(escalated(stakeTl).length).toBeGreaterThan(0);
    expect(escalated(build({ ...stake, profile: "child", sleepMinutes: 20 * 60 + 30 }))).toEqual([]);
    expect(escalated(build({ ...stake, showDeadline: false }))).toEqual([]);
    expect(escalated(build({ ...stake, calmEvenings: true }))).toEqual([]);
    expect(escalated(build({ ...stake, showStreak: false }))).toEqual([]);
    expect(escalated(build({ ...stake, calmEveningsOn: (date) => date === D }))).toEqual([]);
    expect(escalated(build({ ...stake, calmEveningsOn: (date) => date !== D })).length).toBeGreaterThan(0);

    const rest = entryAt(stakeTl, at(D, 23));
    expect(rest).toMatchObject({ state: "rest", level: "rest", pose: "sit_halo", scene: "midnight", flame: "unlit" });
    expect(entryAt(stakeTl, at(D, 23, 59))).toEqual(rest);
    expect(stakeTl.entries.find((e) => e.startsAt === at(D, 23).getTime())).toBeDefined();

    const zaytKt = fs.readFileSync(
      path.resolve(__dirname, "../../android/app/src/main/java/com/anonymous/hafiz/widget/WidgetZayt.kt"),
      "utf8",
    );
    expect(zaytKt).toContain('"last" -> when (pose) {');
    const lastEntries = entriesOn(stakeTl, D).filter((e) => e.level === "last");
    expect(lastEntries.length).toBeGreaterThan(0);
    for (const e of lastEntries) expect(e.state).toBe("open_evening");

    const graceCase = caseOf("probe-at-risk-1900");
    expect(graceCase.oracle.eveningKind).toBe("graceStake");
    const graceLast = graceCase.widgetAt("en", new Date(graceCase.oracle.Rday.getTime() - 30 * MINUTE))!;
    expect(graceLast).toMatchObject({ state: "open_evening", level: "last", flame: "glow", lineKey: true });
    expect(WIDGET_POSE_SETS.eager).toContain(graceLast.pose);
  });

  it("places only named change points, snaps soft points onto reminders, handles al-Kahf, Later, Later chip, and plan notes", () => {
    const namedTl = build({ days: days("done", "2026-11-11", "2026-11-22"), now: at(D, 0, 5) });
    const allowed = new Set(
      [
        ...GROVE_MINUTES.map((m) => CLOCK.at(D, m)),
        at(D, 0, 5),
        at(D, 6),
        at(D, 12),
        at(D, 12, 30),
        at(D, 18),
        at(D, 21),
        at(D, 22),
        at(D, 23),
        at(D, 9, 30),
        at(D, 11, 30),
      ].map((i) => i.getTime()),
    );
    for (const entry of entriesOn(namedTl, D)) {
      if (entry.startsAt >= at(D, 0, 5).getTime()) {
        expect([new Date(entry.startsAt).toISOString(), allowed.has(entry.startsAt)]).toEqual([new Date(entry.startsAt).toISOString(), true]);
      }
    }

    const snapOpts: WidgetOptions = { days: days("done", "2026-09-01", "2026-11-22"), now: at(D, 15) };
    const plain = build(snapOpts);
    const notifications = [at(D, 17, 55), at(D, 21, 4), at(D, 21, 56), at(D, 23, 55), at(addDays(D, 1), 12, 35)].map((i) => i.getTime());
    const moved = build({ ...snapOpts, notificationTimes: notifications });
    const starts = moved.entries.map((e) => e.startsAt);
    // Decorative changes may align, but no reminder may advance or delay a real deadline face.
    expect(starts).toEqual(expect.arrayContaining([notifications[0], +at(D, 21), +at(D, 22)]));
    expect(starts).not.toContain(at(D, 18).getTime());
    expect(entryAt(moved, at(D, 21, 56)).level).not.toBe("last");
    expect(entryAt(plain, at(D, 22))).toMatchObject({ level: "last" });
    expect(starts).toContain(at(addDays(D, 1), 0).getTime());
    for (const entry of moved.entries) {
      const near = notifications.filter((i) => i !== entry.startsAt && Math.abs(i - entry.startsAt) <= WIDGET_NOTIFICATION_CLEARANCE_MS);
      const hard =
        entry.startsAt === moved.generatedAt ||
        [21 * 60, 22 * 60].includes(CLOCK.minutesOf(new Date(entry.startsAt))) ||
        CLOCK.minutesOf(new Date(entry.startsAt)) === 0 ||
        (entry.state === "open_day" && CLOCK.minutesOf(new Date(entry.startsAt)) === 12 * 60 + 30);
      expect([new Date(entry.startsAt).toISOString(), near.length === 0 || hard]).toEqual([new Date(entry.startsAt).toISOString(), true]);
    }

    const kahfOpts: WidgetOptions = { days: days("done", "2026-11-11", addDays(FRIDAY, -1)), now: at(FRIDAY, 7), prayers: prayerTimes, kahf: true };
    const kahfTl = build(kahfOpts);
    const maghrib = prayerTimes(FRIDAY).maghrib;
    const morning = entryAt(kahfTl, at(FRIDAY, 8));
    expect(morning).toMatchObject({ line: "Friday: al-Kahf", tap: "wird", lineTap: "kahf", lineKey: true });
    expect(morning.contentDescription).toMatch(/Double tap to open today's wird\.$/);
    expect(morning.lineDescription).toMatch(/^Friday: al-Kahf\. .*Double tap to open Surah al-Kahf\.$/);
    expect(entryAt(kahfTl, new Date(maghrib.getTime() - MINUTE)).lineTap).toBe("kahf");
    expect(entryAt(kahfTl, maghrib)).toMatchObject({ tap: "wird", lineTap: null, lineDescription: null });
    expect(entryAt(kahfTl, maghrib).line).not.toBe("Friday: al-Kahf");
    expect(entryAt(build({ ...kahfOpts, kahf: false }), at(FRIDAY, 8)).line).not.toBe("Friday: al-Kahf");
    expect(entryAt(kahfTl, at(addDays(FRIDAY, 1), 8)).line).not.toBe("Friday: al-Kahf");

    const laterTl = build({ days: days("done", "2026-11-11", "2026-11-22"), now: at(D, 15), later: { at: at(D, 16, 30), localDate: D } });
    expect(entryAt(laterTl, at(D, 15)).later).toBe("Later: 4:30\u00a0PM");
    expect(entryAt(laterTl, at(D, 15)).contentDescription).toContain("Later: 4:30\u00a0PM");
    expect(laterTl.entries.map((e) => e.startsAt)).toContain(at(D, 16, 30).getTime());
    expect(entryAt(laterTl, at(D, 16, 30)).later).toBeNull();
    expect(entryAt(build({ days: days("done", "2026-11-11", D), now: at(D, 15), later: { at: at(D, 16, 30), localDate: D } }), at(D, 15)).later).toBeNull();

    const chipOpen = { days: days("done", "2026-11-11", "2026-11-22"), laterChip: true };
    const chipToday = entriesOn(build({ ...chipOpen, now: at(D, 7) }), D);
    for (const e of chipToday) {
      const offered = (e.level === "steady" || e.level === "eager") && e.state === "open_day";
      expect([e.level, e.state, e.laterChip]).toEqual([e.level, e.state, offered ? "Later" : null]);
    }
    expect(chipToday.some((e) => e.laterChip === "Later")).toBe(true);
    expect(chipToday.filter((e) => e.level === "calm" || e.level === "rest").every((e) => e.laterChip === null)).toBe(true);
    expect(entriesOn(build({ days: days("done", "2026-11-11", D), laterChip: true, now: at(D, 15) }), D).every((e) => e.laterChip === null)).toBe(true);
    expect(entriesOn(build({ ...chipOpen, now: at(D, 15), later: { at: at(D, 18), localDate: D } }), D).every((e) => e.laterChip === null)).toBe(true);
    expect(entriesOn(build({ ...chipOpen, now: at(D, 15), showNumbers: false }), D).every((e) => e.laterChip === null)).toBe(true);
    expect(entriesOn(build({ days: chipOpen.days, now: at(D, 15) }), D).every((e) => e.laterChip === null)).toBe(true);
    expect(entriesOn(build({ ...chipOpen, now: at(D, 15), language: "ar" }), D).some((e) => e.laterChip === "لاحقًا")).toBe(true);

    const planBase = { days: days("done", "2026-11-11", "2026-11-22"), now: at(D, 9) };
    const planTl = build({ ...planBase, plan: { ...pagePlan(), moreDueAt: at(D, 14) } });
    expect(entryAt(planTl, at(D, 9)).note).toBe("Plan 3 pages; minimum 1 page");
    expect(entryAt(planTl, at(D, 14)).note).not.toBe("Plan 3 pages; minimum 1 page");
    expect(entryAt(build({ ...planBase, plan: { ...pagePlan(), plan: "ayah" } }), at(D, 9)).note).not.toMatch(/Plan/);
  });

  it("stays within day/total/byte budgets for worst week", () => {
    const notifications: number[] = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const date = addDays(D, offset);
      for (const m of [5 * 60 + 35, 9 * 60 + 25, 11 * 60 + 25, 12 * 60 + 5, 17 * 60 + 55, 20 * 60 + 55, 21 * 60 + 55, 22 * 60 + 30]) {
        notifications.push(CLOCK.at(date, m).getTime());
      }
    }
    for (const language of LANGUAGES) {
      const timeline = buildWidgetTimelineWithPicks(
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
      expect(timeline.entries.length).toBeLessThanOrEqual(WIDGET_MAX_ENTRIES);
      expect(utf8Length(JSON.stringify(timeline))).toBeLessThanOrEqual(WIDGET_MAX_BYTES);
      expect(timeline.expiresAt - timeline.generatedAt).toBeLessThanOrEqual(WIDGET_MAX_SPAN_MS);
      for (let offset = 0; offset < 7; offset += 1) {
        const date = addDays(D, offset);
        const starting = timeline.entries.filter((e) => CLOCK.dateOf(new Date(e.startsAt)) === date);
        expect([language, date, starting.length <= WIDGET_MAX_DAY_ENTRIES]).toEqual([language, date, true]);
      }
      expect(timeline.expiresAt).toBe(CLOCK.at(addDays(D, 7), 0).getTime());
      expect(() => serializeWidgetTimeline(timeline)).not.toThrow();
    }
  });

  it("preserves stored picks, calm-to-steady consistency, 10-day variety, and am/pm done slots (3.9, D-10, WP-10)", () => {
    const input = widgetInput({ days: days("done", "2026-11-11", "2026-11-22"), now: at(D, 9) });
    const first = buildWidgetTimelineWithPicks(input);
    expect(first.picks.length).toBeGreaterThan(0);
    const calm = first.picks.find((p) => p.date === D && p.slot === "steady")!;
    const picks = new Map(first.picks.map((p) => [`${p.date}|${p.slot}`, p.key]));
    expect(buildWidgetTimeline({ ...input, picks })).toEqual(first.timeline);
    const other = calm.key === "w.steady.z3" ? "w.steady.z5" : "w.steady.z3";
    expect(entryAt(buildWidgetTimeline({ ...input, picks: new Map([[`${D}|steady`, other]]) }), at(D, 9)).line).toBe(
      other === "w.steady.z3" ? "Today's drop: 1\u00a0page" : "Slick: 1\u00a0page",
    );
    expect(entryAt(buildWidgetTimeline({ ...input, picks: new Map([[`${D}|steady`, "w.done.z1"]]) }), at(D, 9)).line).toBe(
      entryAt(first.timeline, at(D, 9)).line,
    );

    const keysBySlot = new Map<string, string[]>();
    for (const p of first.picks) keysBySlot.set(p.slot, [...(keysBySlot.get(p.slot) ?? []), p.key]);
    for (const [slot, keys] of keysBySlot) {
      if (new Set(keys).size > 1) expect({ slot, repeats: keys.length - new Set(keys).size }).toEqual({ slot, repeats: 0 });
    }
    expect(new Set(keysBySlot.get("steady")).size).toBe(keysBySlot.get("steady")!.length);
    expect(keysBySlot.get("steady")!.length).toBeGreaterThan(2);
    const next = buildWidgetTimelineWithPicks({ ...input, shown: first.picks.map((p) => ({ key: p.key, date: addDays(p.date, -7) })) });
    const published = new Set(first.picks.filter((p) => p.slot === "steady").map((p) => p.key));
    expect(published.has(next.picks.find((p) => p.date === D && p.slot === "steady")!.key)).toBe(false);
    expect(entryAt(next.timeline, at(D, 9)).line).not.toBe(entryAt(first.timeline, at(D, 9)).line);

    const nov29: LocalDate = "2026-11-29";
    const nov29In = widgetInput({ days: days("done", "2026-11-17", "2026-11-28"), now: at(nov29, 8) });
    const nov29First = buildWidgetTimelineWithPicks(nov29In);
    const am = entryAt(nov29First.timeline, at(nov29, 9));
    const pmEntry = entryAt(nov29First.timeline, at(nov29, 19));
    expect([am.level, pmEntry.level]).toEqual(["calm", "steady"]);
    expect(am.line).toMatch(/1\u00a0page/);
    expect(pmEntry.line).toBe(am.line);
    const nov29Replan = buildWidgetTimeline({
      ...nov29In,
      now: at(nov29, 9),
      picks: new Map(nov29First.picks.map((p) => [`${p.date}|${p.slot}`, p.key])),
    });
    expect(entryAt(nov29Replan, at(nov29, 19)).line).toBe(am.line);

    const doneIn = (now: Date, through: LocalDate = D) => widgetInput({ days: days("done", "2026-11-16", through), now, showZayt: true });
    const AM_LINE = "w.done.z12";
    const morningDone = buildWidgetTimelineWithPicks({ ...doneIn(at(D, 7)), picks: new Map([[`${D}|done`, AM_LINE]]) });
    const beforeLine = entryAt(morningDone.timeline, at(D, 9)).line;
    const afterLine = entryAt(morningDone.timeline, at(D, 15)).line;
    expect(afterLine).not.toBe(beforeLine);
    const todayPicks = morningDone.picks.filter((p) => p.date === D);
    expect(todayPicks.find((p) => p.slot === "done")?.key).toBe(AM_LINE);
    const pmPick = todayPicks.find((p) => p.slot === "done:pm")!;
    expect(pmPick.key).not.toBe(AM_LINE);

    const noonDone = buildWidgetTimelineWithPicks({ ...doneIn(at(D, 14)), picks: new Map([[`${D}|done`, AM_LINE]]) });
    const noonToday = noonDone.picks.filter((p) => p.date === D);
    expect(noonToday.filter((p) => p.slot === "done")).toEqual([]);
    expect(noonToday.find((p) => p.slot === "done:pm")?.key).toBe(pmPick.key);
    expect(entryAt(noonDone.timeline, at(D, 15)).line).toBe(afterLine);

    const altPm = pmPick.key === "w.done.z5" ? "w.done.z6" : "w.done.z5";
    const pmReplan = buildWidgetTimelineWithPicks({
      ...doneIn(at(D, 14)),
      picks: new Map([
        [`${D}|done`, AM_LINE],
        [`${D}|done:pm`, altPm],
      ]),
    });
    expect(pmReplan.picks.filter((p) => p.date === D && p.slot.startsWith("done"))).toEqual([{ date: D, slot: "done:pm", key: altPm }]);

    const tomorrow = addDays(D, 1);
    const nextDay = buildWidgetTimelineWithPicks({
      ...doneIn(at(tomorrow, 7), tomorrow),
      shown: morningDone.picks.map((p) => ({ key: p.key, date: p.date })),
    });
    const nextDone = nextDay.picks.filter((p) => p.date === tomorrow && p.slot.startsWith("done"));
    expect(nextDone.length).toBeGreaterThan(0);
    for (const p of nextDone) expect([AM_LINE, pmPick.key]).not.toContain(p.key);
  });

  it("handles expiry/neutral selection, Arabic RTL digits, Zayt/numbers off, lighter-week rollover, and full lifetime count", () => {
    const basic = build({ days: days("done", "2026-11-11", "2026-11-22") });
    expect(basic.expiresAt).toBe(CLOCK.at(addDays(D, 7), 0).getTime());
    expect(selectWidgetEntry(basic, at(D, 10).getTime(), false)).toEqual({ kind: "neutral", reason: "zone" });
    expect(selectWidgetEntry(basic, at(D, 8).getTime(), true)).toEqual({ kind: "neutral", reason: "early" });
    expect(selectWidgetEntry(basic, basic.expiresAt, true)).toEqual({ kind: "neutral", reason: "expired" });

    const ar = build({ days: days("done", "2026-11-11", "2026-11-22"), language: "ar", plan: pagePlan() });
    expect(ar.direction).toBe("rtl");
    for (const e of ar.entries) for (const t of entryTexts(e)) expect([t, /[0-9]/.test(t)]).toEqual([t, false]);

    const minimal = build({
      days: days("done", "2026-11-11", "2026-11-22"),
      showZayt: false,
      showNumbers: false,
      plan: pagePlan(),
      later: { at: at(D, 16), localDate: D },
    });
    expect(entryAt(minimal, at(D, 10)).later).toBeNull();
    for (const e of minimal.entries) {
      expect(e.pose).toBeNull();
      expect(e.count).toBeNull();
      if (!e.state.startsWith("earn_back")) for (const t of entryTexts(e)) expect([t, /\d/.test(t)]).toEqual([t, false]);
    }

    const lighterTl = build({
      days: days("done", "2026-11-11", "2026-11-22"),
      plan: pagePlan(),
      minimum: { pages: 1, minutes: 5 },
      lighter: { minimum: { pages: 0.5, minutes: 3 }, until: addDays(D, 1), previous: { pages: 1, minutes: 5 } },
    });
    const textsOn = (date: LocalDate) => entriesOn(lighterTl, date).flatMap(entryTexts).join(" | ").replace(/\u00a0/g, " ");
    expect(textsOn(D)).toContain("half a page");
    expect(textsOn(addDays(D, 1))).toContain("half a page");
    for (let o = 2; o < 7; o += 1) expect(textsOn(addDays(D, o))).not.toContain("half a page");
    expect(textsOn(addDays(D, 2))).toContain(": 1 page");

    expect(entryAt(build({ days: days("done", "2026-05-08", "2026-11-22") }), at(D, 9)).note).toBe("199 wird days so far");
  });
});

describe("the daily grove and the learned invitation", () => {
  const options: WidgetOptions = {
    now: at(D, 5),
    anchor: { kind: "clock", minutes: 840 },
    days: [
      ...days("done", "2026-11-10", "2026-11-19"),
      ...days("grace", "2026-11-20", "2026-11-21"),
      ...days("done", "2026-11-22", "2026-11-22"),
    ],
  };
  const routineFor = (date: LocalDate) => ({
    from: at(date, 14, 30),
    center: at(date, 15),
    until: at(date, 15, 45),
    strong: true,
  });
  it("shares only rounded daylight hours for each date without expanding the pose timeline", () => {
    const t = build({ ...options, prayers: prayerTimes });
    expect(t.daylight).toEqual(Array.from({ length: 7 }, (_, i) => ({
      startsAt: +at(addDays(D, i), 0), sunriseHour: 6, sunsetHour: 17,
    })));
    expect(t.entries.length).toBeLessThanOrEqual(WIDGET_MAX_ENTRIES);
    expect(t.expiresAt).toEqual(+at(addDays(D, 7), 0));
    expect(utf8Length(serializeWidgetTimeline(t))).toBeLessThan(WIDGET_MAX_BYTES);
    expect(build({ ...options, prayers: prayerTimes, showZayt: false }).daylight).toEqual([]);
    const fallback = { startsAt: +at(D, 0), sunriseHour: 7, sunsetHour: 18 };
    expect(build(options).daylight[0]).toEqual(fallback);
    const extreme = (date: LocalDate) => ({ ...prayerTimes(date), sunrise: at(date, 16) });
    expect(build({ ...options, prayers: extreme }).daylight[0]).toEqual(fallback);
  });

  it("separates the sky from a late anchor without displacing the actual warning, credit or action", () => {
    const baseline = build(options);
    const t = build({ ...options, routineFor, notificationTimes: [+at(D, 14, 25), +at(D, 15, 48)] });
    const atHour = (h: number, m = 0) => entryAt(t, at(D, h, m));
    expect([6, 7, 8, 11, 16, 18, 20, 21, 22].map((h) => atHour(h).scene)).toEqual([
      "dawn",
      "sunrise",
      "morning",
      "day",
      "golden",
      "dusk",
      "night",
      "night",
      "midnight",
    ]);
    expect(atHour(14, 29).pose).not.toBe("hopeful");
    expect(atHour(14, 30).pose).toBe("hopeful");
    expect(atHour(15, 44).pose).toBe("hopeful");
    expect(atHour(15, 45).pose).toBe(entryAt(baseline, at(D, 15, 45)).pose);
    for (const m of [870, 893, 944, 945, 1140, 1260, 1320]) {
      const instant = CLOCK.at(D, m);
      const { count, flame, line, level, tap } = entryAt(baseline, instant);
      expect(entryAt(t, instant)).toMatchObject({ count, flame, line, level, tap });
    }
    expect(t.expiresAt).toBe(baseline.expiresAt);
    expect(entryAt(build({ ...options, routineFor, profile: "child" }), at(D, 15)).pose).not.toBe("hopeful");
  });
  it("keeps the gold celebration but moves the light as the day passes", () => {
    const t = build({ days: days("done", "2026-11-03", D), now: at(D, 9) });
    const moments = [9, 12, 16, 20].map(h => entryAt(t, at(D,h)));
    expect(moments.map(e => e.scene)).toEqual(["radiant", "radiant_high", "radiant_late", "radiant_night"]);
    expect(new Set(moments.map(e => e.flame))).toEqual(new Set(["lit"]));
  });

  it("changes again tomorrow with the app closed and a completed day behind it", () => {
    const tomorrow = addDays(D, 1);
    const t = build({ ...options, days: days("done", "2026-11-02", D), routineFor });
    expect(entryAt(t, at(tomorrow, 8)).scene).toBe("morning");
    expect(entryAt(t, at(tomorrow, 15)).pose).toBe("hopeful");
    expect(entryAt(t, at(tomorrow, 15, 45)).pose).not.toBe("hopeful");
    expect(entryAt(t, at(tomorrow, 16)).scene).toBe("golden");
    expect(t.expiresAt).toBe(+at(addDays(D, 7), 0));
  });
  it("does not hide a morning cue behind an identical ordinary pose", () => {
    const before = build(options);
    const after = build({
      ...options,
      routineFor: (date) => ({ from: at(date, 8), center: at(date, 8, 30), until: at(date, 9, 15), strong: true }),
    });
    expect(entryAt(after, at(D, 8, 30)).pose).not.toBe(entryAt(before, at(D, 8, 30)).pose);
  });
});

describe("Zayt's expression rotation", () => {
  it("reaches eight awake poses and all 14 adult deadline drawings without changing an active slot", () => {
    const awake = new Set<string | null>();
    const deadlines = [new Set(), new Set(), new Set()];
    for (let offset = 0; offset < 5; offset++) {
      const date = addDays(D, offset);
      const back = (n: number) => addDays(date, -n);
      const options = {
        now: at(date, 5),
        days: [...days("done", back(13), back(4)), ...days("grace", back(3), back(2)), ...days("done", back(1), back(1))],
      };
      const timeline = build(options);
      const child = build({ ...options, profile: "child" });
      const calm = build({ ...options, calmEvenings: true });
      const makeUp = build({ ...options, days: options.days.slice(0, -1) });
      for (const hour of [6, 7, 8, 10, 12, 14, 16]) awake.add(entryAt(timeline, at(date, hour)).pose);
      for (const [index, hours] of [4, 2, 1].entries()) {
        const now = at(date, 23 - hours);
        const current = entryAt(timeline, now);
        const refreshed = build({ ...options, now: new Date(+now + MINUTE), language: "ar" });
        expect(refreshed.entries[0].pose).toBe(current.pose);
        expect(entryAt(timeline, new Date(+now + 59 * MINUTE)).pose).toBe(current.pose);
        expect(entryAt(makeUp, at(date, 12 - hours, 30)).pose).not.toBe(current.pose);
        for (const capped of [calm, child]) expect(entryAt(capped, now).pose).not.toBe(current.pose);
        deadlines[index].add(current.pose);
      }
    }
    expect(awake).toEqual(new Set(["bashful", "balance", "playful", "warm", "rest", "wave", "open", "glow"]));
    expect(deadlines).toEqual([
      new Set(["worried", "wistful", "droopy", "peeking", "uneasy"]),
      new Set(["anxious", "startled", "hourglass", "braced", "jolted"]),
      new Set(["panicked", "flustered", "dashing", "frazzled"]),
    ]);
  });
});
