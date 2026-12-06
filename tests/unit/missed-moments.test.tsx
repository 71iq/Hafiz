/**
 * GR2-02: a moment that was earned but never shown comes back once. The owed-moment rules, and the
 * whole path on real SQLite: a session end closed before its context loaded records nothing, the
 * next Home open shows the milestone and records it, and the open after that does not show it.
 */
import { act, render, renderHook, waitFor } from "@testing-library/react-native";
import { SessionHabitCards } from "@/components/habit/SessionHabitCards";
import { loadHabitOverview } from "@/lib/habit/queries";
import { addDays, atLocalTime, localDateOf } from "@/lib/habit/dates";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { runStartOn } from "@/lib/habit/streak";
import { celebratedKey, readCelebrated } from "@/lib/habit/settings";
import type { HabitDay } from "@/lib/habit/types";
import { strings } from "@/lib/i18n/strings";
import { fullWeekKey, GRACE_MOMENT_KEY, homeMomentOf, missedMoments } from "@/lib/engagement/missed-moments";
import { renderCopy } from "@/lib/engagement/copy";
import { weekdayName } from "@/lib/engagement/home-card";
import { useHomeCard, type HomeCardInputs } from "@/lib/engagement/use-home-card";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { seOverview, seResult, seRun } from "@/tests/jest/session-end-fixture";

jest.mock("@/lib/settings/context", () => ({ useSettings: () => ({ isDark: false }) }));
jest.mock("@/components/notifications/ReminderPromptCard", () => ({ ReminderPromptCard: () => null }));
jest.mock("@/components/habit/WidgetOfferCard", () => ({ WidgetOfferCard: () => null }));

const TODAY = "2026-12-10"; // a Thursday
const OLD: HabitDay = { localDate: "2026-01-01", status: "done", fullMet: false };

function owed(
  days: HabitDay[],
  celebrated: readonly string[] = [],
  extra: Partial<Parameters<typeof missedMoments>[0]> = {},
) {
  const sorted = [...days].sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
  const map = new Map(sorted.map((day) => [day.localDate, day]));
  // The run today continues: today's, else yesterday's while today is still open.
  const start = runStartOn(map, map.has(TODAY) ? TODAY : addDays(TODAY, -1));
  return missedMoments({
    days: sorted,
    today: TODAY,
    rules: DEFAULT_HABIT_RULES,
    showStreak: true,
    celebrated: new Set(celebrated),
    runStart: start,
    weekStart: 1,
    khatm: false,
    offApp: false,
    ...extra,
  });
}

describe("the owed moments (GR2-02)", () => {
  it("owes a streak milestone of the past week once, and not one older than 7 days or of an ended run", () => {
    // Day 30 of the run was yesterday; nothing recorded it.
    const days = [OLD, ...seRun(addDays(TODAY, -1), 30)];
    const key = celebratedKey(addDays(TODAY, -30), 30);
    const streak = owed(days, [celebratedKey(addDays(TODAY, -30), 14)]).find((item) => item.kind === "streak");
    expect(streak).toMatchObject({ key, days: 30, date: addDays(TODAY, -1) });
    expect(
      owed(days, [key, celebratedKey(addDays(TODAY, -30), 14)]).find((item) => item.kind === "streak"),
    ).toBeUndefined();
    // Day 30 eight days ago is no longer owed.
    expect(
      owed([OLD, ...seRun(addDays(TODAY, -8), 30)]).find((item) => item.kind === "streak" && item.days === 30),
    ).toBeUndefined();
    // A run that ended (a missed day since) owes nothing for its milestone.
    const ended = [OLD, ...seRun(addDays(TODAY, -3), 30), ...seRun(TODAY, 1)];
    expect(owed(ended).some((item) => item.kind === "streak" && item.days === 30)).toBe(false);
  });

  it("leaves off-app days to the session end, owes them there, and owes nothing with the streak hidden", () => {
    const days = [
      OLD,
      ...seRun(addDays(TODAY, -2), 6),
      { localDate: addDays(TODAY, -1), status: "done" as const, fullMet: false, offApp: true },
    ];
    const shown = [celebratedKey(addDays(TODAY, -7), 3)];
    expect(owed(days, shown).some((item) => item.kind === "streak" && item.days === 7)).toBe(false);
    expect(owed(days, shown, { offApp: true }).find((item) => item.kind === "streak")).toMatchObject({
      days: 7,
      offApp: true,
    });
    expect(owed(days, shown, { offApp: true, showStreak: false }).some((item) => item.kind === "streak")).toBe(false);
  });

  it("owes a full week after the first week, by its own key, and the khatm first", () => {
    // Monday 30 Nov to Sunday 6 Dec 2026, all wird days, after an earlier history.
    const days = [...seRun("2026-11-20", 5), ...seRun(addDays(TODAY, -1), 16)];
    const week = owed(days).find((item) => item.kind === "week");
    expect(week).toMatchObject({ key: fullWeekKey("2026-11-30"), date: "2026-12-06" });
    expect(owed(days, [fullWeekKey("2026-11-30")]).some((item) => item.kind === "week")).toBe(false);
    // The first 7 wird days are the first week's own lines.
    expect(owed(seRun("2026-12-06", 7)).some((item) => item.kind === "week")).toBe(false);
    expect(owed(days, [], { khatm: true })[0]).toMatchObject({ kind: "khatm" });
  });

  it("says an earlier day's milestone with its weekday and today's plainly, each count once, in both languages", () => {
    const render =
      (language: "en" | "ar") =>
      (key: string, values = {}) =>
        renderCopy(key, values, { language });
    const moments = [
      { kind: "streak" as const, key: "a", date: addDays(TODAY, -2), days: 30, offApp: false },
      { kind: "grace" as const, key: GRACE_MOMENT_KEY, date: addDays(TODAY, -2) },
    ];
    const en = homeMomentOf(moments, {
      today: TODAY,
      graceHeld: 2,
      render: render("en"),
      weekdayOf: (d) => weekdayName(d, "en"),
    });
    expect(en?.card?.title.text).toBe("On Tuesday, your streak reached 30 days!");
    expect(en?.card?.lines.map((line) => line.text)).toEqual(["Grace day earned! You hold 2 now."]);
    expect(en?.keys).toEqual(["a", GRACE_MOMENT_KEY]);
    const ar = homeMomentOf(moments, {
      today: TODAY,
      graceHeld: 2,
      render: render("ar"),
      weekdayOf: (d) => weekdayName(d, "ar"),
    });
    expect(ar?.card?.title.text).toBe("يوم الثلاثاء بلغت سلسلتك ٣٠ يومًا!");
    const today = homeMomentOf([{ kind: "lifetime", key: "b", date: TODAY, value: 100, offApp: false }], {
      today: TODAY,
      graceHeld: 0,
      render: render("en"),
      weekdayOf: (d) => weekdayName(d, "en"),
    });
    expect(today?.card?.title.text).toBe("A new milestone!");
  });
});

describe("a missed moment comes back once (GR2-02)", () => {
  let store: OutboxDatabase;
  const now = new Date();
  const today = localDateOf(now);
  const yesterday = addDays(today, -1);

  beforeEach(async () => {
    store = await openOutboxDatabase();
    // 30 wird days through yesterday: yesterday's session end reached the 30-day milestone.
    const stamp = new Date(now.getTime() - 86_400_000).toISOString();
    for (const day of seRun(yesterday, 30)) {
      store.sql
        .prepare(
          "INSERT INTO habit_days (local_date, status, minimum_met, created_at, updated_at) VALUES (?, 'done', 1, ?, ?)",
        )
        .run(day.localDate, stamp, stamp);
    }
  });
  afterEach(async () => {
    await store.close();
  });

  const inputs = {
    language: "en",
    step: { kind: "home", reason: "done" },
    planUnit: "page",
    wirdLeft: false,
    planLeft: null,
    newLinesLeft: 0,
    hasMemorized: true,
    showZayt: false,
  } as unknown as HomeCardInputs;

  it("records nothing when the session end closes first, then Home shows it once and the next open does not", async () => {
    // Yesterday's session end: Done before its context loaded.
    const sessionOverview = seOverview(seRun(yesterday, 30), {
      today: yesterday,
      now: atLocalTime(yesterday, 15 * 60),
    });
    const session = render(
      <SessionHabitCards input={seResult(sessionOverview)} db={store.db} language="en" isDark={false} s={strings.en} />,
    );
    session.unmount();
    await act(async () => new Promise((done) => setTimeout(done, 100)));
    const key = celebratedKey(addDays(today, -30), 30);
    expect([...(await readCelebrated(store.db))]).toEqual([]);

    // The next Home open: the milestone is owed, shown once and recorded.
    const overview = await loadHabitOverview(store.db, { now });
    const first = renderHook(() => useHomeCard(store.db, overview, inputs));
    await waitFor(() => expect(first.result.current.card).not.toBeNull());
    const moment = first.result.current.card!.model.moment;
    expect(moment?.card?.title.text).toBe(`On ${weekdayName(yesterday, "en")}, your streak reached 30 days!`);
    expect(moment?.keys).toContain(key);
    await waitFor(async () => expect((await readCelebrated(store.db)).has(key)).toBe(true));
    first.unmount();

    // A second open does not show it.
    const again = await loadHabitOverview(store.db, { now });
    const second = renderHook(() => useHomeCard(store.db, again, inputs));
    await waitFor(() => expect(second.result.current.card).not.toBeNull());
    expect(second.result.current.card!.model.moment).toBeNull();
    second.unmount();
  });
});
