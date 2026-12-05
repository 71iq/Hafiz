/**
 * GR2-03: the session end and the replan after it, counted on a large sanitized history (604 page
 * cards, a year of daily reviews). Counts of daily-plan builds and statements, not wall time.
 */
import * as dailyPlan from "@/lib/hifz/daily-plan";
import { readDuePages } from "@/lib/engagement/due-page";
import { KHATM_KEY } from "@/lib/engagement/session-end";
import { loadSessionEndCard, loadSessionEndContext, loadSessionEndOffers } from "@/lib/engagement/session-end-load";
import { addDays, atLocalTime } from "@/lib/habit/dates";
import { loadHabitOverview } from "@/lib/habit/queries";
import { pageCardId } from "@/lib/hifz/units";
import { loadReminderContext } from "@/lib/notifications/schedule";
import { LARGE_SESSION_ID, seedLargeHistory } from "@/tests/jest/large-history";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("expo-router", () => ({ router: { push: jest.fn(), navigate: jest.fn() } }));

const TODAY = "2026-12-10";
const NOW = atLocalTime(TODAY, 15 * 60);
const HORIZON = Array.from({ length: 15 }, (_, index) => addDays(TODAY, index));

let store: OutboxDatabase;
const plans = jest.spyOn(dailyPlan, "buildDailyPlan");

beforeAll(async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  store = await openOutboxDatabase();
  await seedLargeHistory(store, { today: TODAY, now: NOW });
}, 120_000);

afterAll(async () => {
  await store.close();
});

async function counted<T>(work: () => Promise<T>): Promise<{ value: T; plans: number; statements: string[] }> {
  plans.mockClear();
  const before = store.statements.length;
  const value = await work();
  return { value, plans: plans.mock.calls.length, statements: store.statements.slice(before) };
}

async function sessionResult() {
  const overview = await loadHabitOverview(store.db, { now: NOW });
  return {
    event: { kind: "minimum_met" as const, length: overview.streak.length },
    overview,
    againCount: 0,
    total: 20,
    durationMs: 20 * 60_000,
  };
}

/** isFullHafiz's page list (lib/hifz/memorized-ayahs.ts readMemorizedPageNumbers). */
const wholeQuranRead = (sql: string) => sql.includes("SELECT id, suspended_at FROM study_cards");
const khatmWindowRead = (sql: string) => sql.includes("awarded_before");

describe("the session end's reads on a large history (GR2-03)", () => {
  it("fills the card with one daily plan and leaves the resolver and the offer reads to the second stage", async () => {
    const result = await sessionResult();
    const card = await counted(() => loadSessionEndCard(store.db, result, { language: "en", now: NOW }));
    // loadTodayWird builds today's plan once; the resolver waits for the second stage, and nothing
    // plans later dates.
    expect(card.plans).toBe(1);
    expect(card.value.context.offers.shownToday).toBe(true);
    expect(card.value.context.remaining).toBeNull();
    const offers = await counted(() => loadSessionEndOffers(store.db, result, card.value, { now: NOW }));
    // The resolver's one plan, and what is left today.
    expect(offers.plans).toBe(1);
    expect(offers.value.context.remaining).not.toBeNull();
    // The two stages make the same context, with the same reads, as the one call.
    const { value: whole, statements } = await counted(() =>
      loadSessionEndContext(store.db, result, { language: "en", now: NOW }),
    );
    expect(statements.length).toBeLessThanOrEqual(card.statements.length + offers.statements.length);
    expect(offers.value.context).toEqual({ ...whole.context, now: offers.value.context.now });
    expect(whole.context.totals).toEqual({ pages: 20, minutes: 20, newLines: 0 });
    expect(whole.context.khatm).toBe("held");
  });

  it("runs the khatm window read only after the whole-Quran precheck holds, and neither once recorded", async () => {
    const result = await sessionResult();
    const card = () => counted(() => loadSessionEndCard(store.db, result, { language: "en", now: NOW }));
    const pageLists = (statements: string[]) => statements.filter(wholeQuranRead).length;
    const windows = (statements: string[]) => statements.filter(khatmWindowRead).length;

    store.sql
      .prepare("INSERT INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)")
      .run(KHATM_KEY, NOW.toISOString(), NOW.toISOString());
    // Recorded: no whole-Quran read and no window read (other reads list the pages for their own use).
    const recorded = await card();
    expect(windows(recorded.statements)).toBe(0);
    expect(recorded.value.context.khatm).toBeNull();
    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(KHATM_KEY);

    // Owed and complete: the precheck, then the window.
    const full = await card();
    expect(pageLists(full.statements)).toBe(pageLists(recorded.statements) + 1);
    expect(windows(full.statements)).toBe(1);
    expect(full.value.context.khatm).toBe("held");

    // One page short of the whole Quran: the precheck fails and the window is not read.
    store.sql.prepare("UPDATE study_cards SET suspended_at = ? WHERE id = ?").run(NOW.toISOString(), pageCardId(604));
    const short = await card();
    expect(pageLists(short.statements)).toBe(pageLists(recorded.statements) + 1);
    expect(windows(short.statements)).toBe(0);
    expect(short.value.context.khatm).toBeNull();
    store.sql.prepare("UPDATE study_cards SET suspended_at = NULL WHERE id = ?").run(pageCardId(604));
  });
});

describe("the replan's due pages on a large history (GR2-03)", () => {
  it("builds each later date's plan once, then reuses it until a review changes the history", async () => {
    const first = await counted(() => readDuePages(store.db, HORIZON, { now: NOW, today: TODAY }));
    // At most one plan a date; dates whose plan is unchanged since an earlier read are not rebuilt.
    expect(first.plans).toBeLessThanOrEqual(HORIZON.length);
    const again = await counted(() => readDuePages(store.db, HORIZON, { now: NOW, today: TODAY }));
    // Only today is built again (its stored list, here absent, and the clock decide it).
    expect(again.plans).toBe(1);
    expect(again.value).toEqual(first.value);

    // The widget's later dates, read right after the replan, reuse the same plans.
    const widget = await counted(() => readDuePages(store.db, HORIZON.slice(1, 9), { now: NOW, today: TODAY }));
    expect(widget.plans).toBe(0);

    // A grade of a page due later changes the answer: every later date is built again, and the
    // result matches a fresh read with nothing kept.
    const later = first.value.get(addDays(TODAY, 3));
    expect(later).toBeDefined();
    const stamp = new Date(NOW.getTime() + 60_000).toISOString();
    store.sql
      .prepare(
        `INSERT INTO study_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at, session_id, local_date, tz)
         VALUES (?, 3, 2, ?, 30, 5, 30, 30, ?, ?, ?, 'UTC')`,
      )
      .run(pageCardId(later!.page), addDays(TODAY, 30), stamp, LARGE_SESSION_ID, TODAY);
    store.sql
      .prepare("UPDATE study_cards SET last_review = ?, due = ? WHERE id = ?")
      .run(stamp, atLocalTime(addDays(TODAY, 30), 0).toISOString(), pageCardId(later!.page));
    const after = await counted(() => readDuePages(store.db, HORIZON, { now: NOW, today: TODAY }));
    expect(after.plans).toBe(HORIZON.length);
    let fresh: Map<string, unknown> | null = null;
    await jest.isolateModulesAsync(async () => {
      const isolated = jest.requireActual<typeof import("@/lib/engagement/due-page")>("@/lib/engagement/due-page");
      fresh = await isolated.readDuePages(store.db, HORIZON, { now: NOW, today: TODAY });
    });
    expect(after.value).toEqual(fresh);
    expect(after.value.get(addDays(TODAY, 3))?.page).not.toBe(later!.page);
  });

  it("plans the reminders' 15 dates with at most 3 daily plans once the history is unchanged", async () => {
    await loadReminderContext(store.db, { now: NOW, language: "en" });
    const replan = await counted(() => loadReminderContext(store.db, { now: NOW, language: "en" }));
    // readTodayStep (the resolver and today's wird) and today's due page; later dates are reused.
    expect(replan.plans).toBeLessThanOrEqual(3);
  });
});
