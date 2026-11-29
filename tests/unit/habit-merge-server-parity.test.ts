import fs from "node:fs";
import path from "node:path";
import * as fc from "fast-check";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { mergeHabitDays } from "@/lib/habit/merge";
import { HABIT_RULES_FROM, oldRulesThroughOf, type HabitRules } from "@/lib/habit/rules-date";
import { computeStreak, toDayMap } from "@/lib/habit/streak";
import { EARNED_STATUSES, effectiveStatus, type DayStatus, type HabitDayRow } from "@/lib/habit/types";

/**
 * supabase/tests/habit-merge-cases.json is the shared contract between lib/habit/merge.ts and the
 * server trigger private.merge_habit_day. This test proves every expected row is what the TypeScript
 * merge returns for each order of its inputs; supabase/tests/learning_consistency.test.sql proves the
 * server returns the same rows. Regenerate with UPDATE_HABIT_MERGE_FIXTURE=1 after a deliberate change.
 *
 * Times mostly use one spelling (".000Z"). The server stores instants, so it never sees the spelling.
 * The excuse register therefore orders by instant, then reason, on both sides, and the spelling only
 * picks which equal string the client keeps; the named "spelled differently" cases pin that down.
 */
const FIXTURE = path.join(process.cwd(), "supabase/tests/habit-merge-cases.json");
const TODAY = "2026-11-13";
const T = (hour: number) => `2026-11-13T${String(hour).padStart(2, "0")}:00:00.000Z`;

type MergeCase = { name: string; rows: HabitDayRow[]; expected: HabitDayRow };

function row(overrides: Partial<HabitDayRow> = {}): HabitDayRow {
  const base: HabitDayRow = {
    local_date: TODAY,
    status: "done",
    earned_status: "done",
    reason: null,
    excuse_updated_at: null,
    minimum_met: 0,
    full_met: 0,
    manzil_cycle_completed: 0,
    source_session_id: null,
    credited_through: null,
    tz: "Asia/Amman",
    created_at: T(8),
    updated_at: T(8),
    ...overrides,
  };
  return { ...base, status: effectiveStatus(base.earned_status, base.reason) };
}

const excuse = (reason: HabitDayRow["reason"], at: string) =>
  row({ earned_status: null, reason, excuse_updated_at: at, created_at: at, updated_at: at });

function mergeAll(rows: HabitDayRow[]): HabitDayRow {
  return rows.slice(1).reduce((merged, next) => mergeHabitDays(merged, next), rows[0]);
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
  );
}

const time = fc.constantFrom(T(6), T(9), T(11));
const arbitraryRow = fc
  .record({
    earned_status: fc.constantFrom(null, ...EARNED_STATUSES),
    reason: fc.constantFrom(null, "illness", "travel", "menstruation", "other"),
    excuse_updated_at: fc.option(time),
    minimum_met: fc.constantFrom(0, 1),
    full_met: fc.constantFrom(0, 1),
    manzil_cycle_completed: fc.constantFrom(0, 1),
    source_session_id: fc.constantFrom(null, "s1", "s2"),
    credited_through: fc.constantFrom(null, T(7), T(10)),
    tz: fc.constantFrom(null, "Asia/Amman", "Europe/Berlin"),
    created_at: time,
    updated_at: time,
  })
  .map((fields) =>
    row({ ...fields, reason: fields.excuse_updated_at === null ? null : fields.reason } as Partial<HabitDayRow>),
  );

function buildCases(): MergeCase[] {
  const named: Array<[string, HabitDayRow[]]> = [
    ["higher precedence wins and flags OR", [row({ earned_status: "grace" }), row({ earned_status: "done", minimum_met: 1 })]],
    ["full and minimum flags OR, later update kept", [row({ full_met: 1 }), row({ minimum_met: 1, updated_at: T(9) })]],
    ["manzil cycle flag ORs", [row({ manzil_cycle_completed: 1 }), row({ earned_status: "made_up" })]],
    ["later withdrawal removes the excuse", [excuse("travel", T(8)), excuse(null, T(10))]],
    ["withdrawal keeps a recited day", [row({ earned_status: "done" }), excuse(null, T(10))]],
    ["pause, excuse, then withdrawal", [row({ earned_status: "paused" }), excuse("travel", T(8)), excuse(null, T(10))]],
    ["older withdrawal loses to the excuse", [excuse("travel", T(8)), excuse(null, T(7))]],
    ["recited day shows over an excuse", [row({ earned_status: "made_up" }), excuse("illness", T(8))]],
    ["excuse shows over a grace day", [row({ earned_status: "grace" }), excuse("illness", T(8))]],
    ["excuse shows over a pause", [row({ earned_status: "paused" }), excuse("other", T(9))]],
    ["earned back shows over an excuse", [row({ earned_status: "earned_back" }), excuse("other", T(9))]],
    [
      "later make-up credit kept",
      [
        row({ earned_status: "made_up", credited_through: T(7) }),
        row({ earned_status: "made_up", credited_through: T(8) }),
      ],
    ],
    ["credit kept when only one side has it", [row({ credited_through: T(7) }), row({ credited_through: null })]],
    [
      "equal status ties on session id",
      [
        row({ source_session_id: "s1", tz: "Europe/Berlin" }),
        row({ source_session_id: "s2", tz: "Asia/Amman" }),
      ],
    ],
    ["equal status and session ties on zone", [row({ tz: "Asia/Amman" }), row({ tz: "Europe/Berlin" })]],
    ["null session sorts first", [row({ source_session_id: null, tz: "Europe/Berlin" }), row({ source_session_id: "s1", tz: null })]],
    ["same excuse time ties on reason", [excuse("illness", T(9)), excuse("travel", T(9))]],
    // D-29: a v4 client uploads 'other' for an excuse an older client uploaded with its reason.
    ["v4 'other' ties a legacy reason that sorts before it", [excuse("illness", T(9)), excuse("other", T(9))]],
    ["v4 'other' ties a legacy reason that sorts after it", [excuse("travel", T(9)), excuse("other", T(9))]],
    ["a later v4 'other' replaces a legacy reason", [excuse("menstruation", T(8)), excuse("other", T(10))]],
    ["a legacy withdrawal after a v4 excuse removes it", [excuse("other", T(8)), excuse(null, T(10))]],
    [
      "same instant spelled differently ties on reason",
      [excuse("illness", "2026-11-13T12:00:00Z"), excuse("travel", "2026-11-13T12:00:00.000Z")],
    ],
    [
      "same instant spelled differently, reason before spelling",
      [excuse("travel", "2026-11-13T12:00:00Z"), excuse("illness", "2026-11-13T12:00:00.000Z")],
    ],
    [
      "same instant spelled differently, excuse beats withdrawal",
      [excuse(null, "2026-11-13T12:00:00.000Z"), excuse("other", "2026-11-13T12:00:00Z")],
    ],
    ["nothing recorded stays uncovered", [row({ earned_status: null }), row({ earned_status: null, updated_at: T(9) })]],
    ["earliest creation and latest update", [row({ created_at: T(6), updated_at: T(7) }), row({ created_at: T(9), updated_at: T(11) })]],
    ["identical rows are idempotent", [row({ earned_status: "earned_back", minimum_met: 1 }), row({ earned_status: "earned_back", minimum_met: 1 })]],
    // D-16: '!' sorts below every UUID character, so a real session wins an off-app entry's tie.
    [
      "a real session beats an off-app entry for the same day",
      [
        row({ minimum_met: 1, source_session_id: "!offapp:ffffffff-ffff-4fff-8fff-ffffffffffff", tz: "Europe/Berlin" }),
        row({ minimum_met: 1, source_session_id: "0a9d7e21-5b3c-4f60-8e14-7c2a9b1d4f33", tz: "Asia/Amman" }),
      ],
    ],
    [
      "an off-app make-up loses to a real done day",
      [
        row({ earned_status: "made_up", minimum_met: 1, source_session_id: "!offapp:6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10" }),
        row({ earned_status: "done", minimum_met: 1, source_session_id: null }),
      ],
    ],
    [
      "an off-app entry keeps its mark over a session-less reconcile row",
      [row({ minimum_met: 1, source_session_id: null }), row({ minimum_met: 1, source_session_id: "!offapp:6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10" })],
    ],
  ];
  const pairs = fc.sample(fc.tuple(arbitraryRow, arbitraryRow), { seed: 20261113, numRuns: 40 });
  const triples = fc.sample(fc.tuple(arbitraryRow, arbitraryRow, arbitraryRow), { seed: 1113, numRuns: 12 });
  return [
    ...named.map(([name, rows]) => ({ name, rows })),
    ...pairs.map((rows, i) => ({ name: `generated pair ${i + 1}`, rows })),
    ...triples.map((rows, i) => ({ name: `generated triple ${i + 1}`, rows })),
  ].map(({ name, rows }) => ({ name, rows, expected: mergeAll(rows) }));
}

describe("server habit merge fixture (DB-02)", () => {
  const cases = buildCases();
  if (process.env.UPDATE_HABIT_MERGE_FIXTURE === "1") {
    fs.writeFileSync(FIXTURE, `${JSON.stringify(cases, null, 2)}\n`);
  }
  const fixture: MergeCase[] = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));

  it("holds exactly the cases this test builds", () => {
    expect(fixture).toEqual(cases);
  });

  it.each(fixture.map((entry) => [entry.name, entry] as const))("%s: every order merges to the expected row", (_, entry) => {
    for (const order of permutations(entry.rows)) {
      expect(mergeAll(order)).toEqual(entry.expected);
    }
  });
});

/**
 * D-29: after migration 20261128140000 the trigger stores 'other' for any reason, after the merge.
 * learning_consistency.test.sql expects each stored row to be the fixture's expected row with its
 * reason replaced; this proves that holds for every order, because the backstop picks the same excuse
 * (time and presence) as the merge of the original rows. Times compare as instants, as the server
 * stores them.
 */
describe("server excuse backstop (D-29)", () => {
  const shared = (row: HabitDayRow): HabitDayRow => ({ ...row, reason: row.reason === null ? null : "other" });
  const instants = (row: HabitDayRow) => ({
    ...row,
    excuse_updated_at: row.excuse_updated_at === null ? null : new Date(row.excuse_updated_at).toISOString(),
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  });
  const serverStore = (rows: HabitDayRow[]) =>
    rows.slice(1).reduce((stored, next) => shared(mergeHabitDays(stored, next)), shared(rows[0]));
  const fixture: MergeCase[] = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));

  it.each(fixture.map((entry) => [entry.name, entry] as const))("%s: the stored row is the merge with 'other'", (_, entry) => {
    for (const order of permutations(entry.rows)) {
      expect(instants(serverStore(order))).toEqual(instants(shared(entry.expected)));
    }
  });

  it("keeps every excused day excused", () => {
    for (const entry of fixture) {
      expect({ name: entry.name, status: serverStore(entry.rows).status }).toEqual({ name: entry.name, status: entry.expected.status });
    }
  });
});

/**
 * supabase/tests/habit-streak-cases.json is the contract between lib/habit/streak.ts and the server's
 * private.habit_streak across the rules date (D-02): runs before, on and after HABIT_RULES_FROM, with
 * and without old-rule markers (one `habit_old_rules_run_<date>` key per upgraded device, or the bare
 * key). The server never sees the make-up cutoff, so it keeps the run all day on the make-up day,
 * which is the client with the window open. supabase/tests/learning_consistency.test.sql checks the
 * server against every case. Regenerate with UPDATE_HABIT_STREAK_FIXTURE=1 after a deliberate change.
 */
const STREAK_FIXTURE = path.join(process.cwd(), "supabase/tests/habit-streak-cases.json");
type Marker = { key: string; value: string };
type StreakCase = {
  name: string;
  today: LocalDate;
  days: { local_date: LocalDate; status: DayStatus }[];
  markers: Marker[];
  expected: number;
};

const marker = (date: LocalDate): Marker => ({ key: `habit_old_rules_run_${date}`, value: date });

function streakCase(name: string, today: LocalDate, days: StreakCase["days"], markers: Marker[] = []): StreakCase {
  const rules: HabitRules = { from: HABIT_RULES_FROM, oldRulesThrough: oldRulesThroughOf(markers.map((entry) => entry.value)) };
  const map = toDayMap(days.map((entry) => ({ localDate: entry.local_date, status: entry.status, fullMet: false })));
  return { name, today, days, markers, expected: computeStreak(map, today, { makeUpOpen: true, rules }).length };
}

function buildStreakCases(): StreakCase[] {
  const from = HABIT_RULES_FROM;
  const span = (first: LocalDate, statuses: DayStatus[]) =>
    statuses.map((status, index) => ({ local_date: addDays(first, index), status }));
  const mixed: DayStatus[] = ["done", "excused", "grace", "paused", "earned_back", "made_up", "done"];
  const named: StreakCase[] = [
    streakCase("run before the date keeps the deployed weights", addDays(from, 3), span(addDays(from, -3), mixed)),
    streakCase("run starting on the date counts wird days only", addDays(from, 6), span(from, mixed)),
    streakCase("run starting after the date counts wird days only", addDays(from, 10), span(addDays(from, 4), mixed)),
    streakCase("marked run keeps the deployed weights", addDays(from, 10), span(addDays(from, 4), mixed), [marker(addDays(from, 4))]),
    streakCase("marker inside the run keeps the deployed weights", addDays(from, 10), span(addDays(from, 4), mixed), [marker(addDays(from, 7))]),
    streakCase(
      "a day synced before a marked start keeps the run old",
      addDays(from, 10),
      span(addDays(from, 3), ["done", ...mixed]),
      [marker(addDays(from, 4))],
    ),
    streakCase(
      "the latest of two device markers applies",
      addDays(from, 10),
      span(addDays(from, 4), mixed),
      [marker(addDays(from, 1)), marker(addDays(from, 6))],
    ),
    streakCase("bare key with a JSON list", addDays(from, 10), span(addDays(from, 4), mixed), [
      { key: "habit_old_rules_run", value: JSON.stringify([addDays(from, 1), addDays(from, 4)]) },
    ]),
    streakCase("marker before the run does not apply", addDays(from, 10), span(addDays(from, 4), mixed), [marker(addDays(from, 2))]),
    streakCase("malformed marker counts as absent", addDays(from, 10), span(addDays(from, 4), mixed), [
      { key: "habit_old_rules_run_x", value: "{not json" },
    ]),
    streakCase(
      "make-up day keeps the older run and today, by the older run's start",
      addDays(from, 2),
      [...span(addDays(from, -3), ["done", "grace", "excused", "done"]), { local_date: addDays(from, 2), status: "done" }],
    ),
    streakCase(
      "a run that ended before the date, then a new one",
      addDays(from, 5),
      [...span(addDays(from, -6), ["done", "grace", "done"]), ...span(addDays(from, 2), ["done", "excused", "done", "grace"])],
    ),
  ];
  const statusArb = fc.constantFrom<DayStatus>("done", "done", "made_up", "excused", "grace", "paused", "earned_back");
  const generated = fc
    .sample(
      fc.record({
        start: fc.integer({ min: -12, max: 8 }),
        statuses: fc.array(fc.option(statusArb, { nil: null, freq: 6 }), { minLength: 1, maxLength: 16 }),
        todayAfter: fc.integer({ min: -1, max: 3 }),
        markAt: fc.option(fc.integer({ min: 0, max: 18 }), { nil: null }),
      }),
      { seed: 20261128, numRuns: 40 },
    )
    .map(({ start, statuses, todayAfter, markAt }, index) => {
      const first = addDays(from, start);
      const days = statuses.flatMap((status, offset) => (status ? [{ local_date: addDays(first, offset), status }] : []));
      const today = addDays(first, statuses.length + todayAfter);
      return streakCase(`generated ${index + 1}`, today, days, markAt === null ? [] : [marker(addDays(first, markAt))]);
    });
  return [...named, ...generated];
}

describe("server streak fixture across the rules date (D-02)", () => {
  const cases = buildStreakCases();
  if (process.env.UPDATE_HABIT_STREAK_FIXTURE === "1") {
    fs.writeFileSync(STREAK_FIXTURE, `${JSON.stringify(cases, null, 2)}\n`);
  }
  const fixture: StreakCase[] = JSON.parse(fs.readFileSync(STREAK_FIXTURE, "utf8"));

  it("holds exactly the cases this test builds", () => {
    expect(fixture).toEqual(cases);
  });

  it("pins the named cases", () => {
    const byName = new Map(fixture.map((entry) => [entry.name, entry.expected]));
    expect(byName.get("run before the date keeps the deployed weights")).toBe(6);
    expect(byName.get("run starting on the date counts wird days only")).toBe(3);
    expect(byName.get("marked run keeps the deployed weights")).toBe(6);
    expect(byName.get("marker inside the run keeps the deployed weights")).toBe(6);
    expect(byName.get("a day synced before a marked start keeps the run old")).toBe(7);
    expect(byName.get("the latest of two device markers applies")).toBe(6);
    expect(byName.get("bare key with a JSON list")).toBe(6);
    expect(byName.get("marker before the run does not apply")).toBe(3);
    expect(byName.get("malformed marker counts as absent")).toBe(3);
    expect(byName.get("make-up day keeps the older run and today, by the older run's start")).toBe(5);
    expect(byName.get("a run that ended before the date, then a new one")).toBe(2);
  });
});
