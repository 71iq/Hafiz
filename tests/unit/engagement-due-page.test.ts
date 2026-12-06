/**
 * GR1-05 (the LR-2 and LR-5 fallback): lib/engagement/due-page.ts reads the first page each date's
 * review starts with, its surah and the date's page count, without writing anything. A later date's
 * answer must be the list loadTodayWird builds on that date when nothing is reviewed before it.
 */
import { addDays, atLocalTime, type LocalDate } from "@/lib/habit/dates";
import { firstDuePageOn, readDuePages } from "@/lib/engagement/due-page";
import { declareMemorizedPages, loadTodayWird } from "@/lib/hifz/pages";
import { DEFAULT_HIFZ_PLAN, writeHifzPlan, type HifzPlan } from "@/lib/hifz/plan";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const TODAY: LocalDate = "2026-11-20";
const PLAN: HifzPlan = { ...DEFAULT_HIFZ_PLAN, cycleDays: 10, newPerDay: 0, method: "review_only" };

/** Synthetic page mapping: page 1 is surah 1, pages 2 to 11 surah 2, pages 12 to 20 surah 3. */
function seedPages(store: OutboxDatabase) {
  const insert = store.sql.prepare(
    "INSERT INTO quran_text (surah, ayah, text_uthmani, text_clean, v2_page) VALUES (?, ?, 'x', 'x', ?)",
  );
  for (let page = 1; page <= 20; page += 1) {
    const surah = page === 1 ? 1 : page <= 11 ? 2 : 3;
    insert.run(surah, page * 2, page);
    insert.run(surah, page * 2 + 1, page);
  }
}

describe("first due page (GR1-05, LR-5 fallback)", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
    seedPages(store);
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(async () => {
    await store.close();
    jest.restoreAllMocks();
  });

  it("is null without a plan, for an ayah plan, before any page card and for a past date", async () => {
    const now = atLocalTime(TODAY, 600);
    expect(await firstDuePageOn(store.db, TODAY, { now })).toBeNull();
    await writeHifzPlan(store.db, PLAN);
    expect(await firstDuePageOn(store.db, TODAY, { now })).toBeNull();
    await declareMemorizedPages(store.db, {
      pages: [1, 2, 3],
      cycleDays: 10,
      now: atLocalTime(addDays(TODAY, -20), 600),
    });
    expect(await firstDuePageOn(store.db, addDays(TODAY, -1), { now })).toBeNull();
    await writeHifzPlan(store.db, { ...PLAN, unit: "ayah" });
    expect(await firstDuePageOn(store.db, TODAY, { now })).toBeNull();
  });

  it("matches today's stored list, minus pages reviewed, and writes nothing", async () => {
    const now = atLocalTime(TODAY, 600);
    await writeHifzPlan(store.db, PLAN);
    await declareMemorizedPages(store.db, {
      pages: Array.from({ length: 20 }, (_, index) => index + 1),
      cycleDays: 10,
      now: atLocalTime(addDays(TODAY, -12), 600),
    });
    const before = store.statements.length;
    const early = await firstDuePageOn(store.db, TODAY, { now });
    // Read-only: no INSERT, UPDATE or DELETE was sent.
    expect(store.statements.slice(before).filter((sql) => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql))).toEqual([]);
    const wird = (await loadTodayWird(store.db, now))!;
    expect(wird.todo.length).toBeGreaterThan(1);
    const first = wird.todo[0].page;
    const expected = { page: first, surah: first === 1 ? 1 : first <= 11 ? 2 : 3, pages: wird.todo.length };
    expect(early).toEqual(expected);
    expect(await firstDuePageOn(store.db, TODAY, { now })).toEqual(expected);
  });

  it("drops a listed page whose card was suspended or deleted after the list was stored", async () => {
    const now = atLocalTime(TODAY, 600);
    await writeHifzPlan(store.db, PLAN);
    await declareMemorizedPages(store.db, {
      pages: Array.from({ length: 20 }, (_, index) => index + 1),
      cycleDays: 10,
      now: atLocalTime(addDays(TODAY, -12), 600),
    });
    const stored = (await loadTodayWird(store.db, now))!;
    expect(stored.todo.length).toBeGreaterThan(2);
    const [first, second] = stored.todo;
    store.sql.prepare("UPDATE study_cards SET suspended_at = ? WHERE id = ?").run(now.toISOString(), first.cardId);
    store.sql.prepare("UPDATE study_cards SET deleted_at = ? WHERE id = ?").run(now.toISOString(), second.cardId);
    const wird = (await loadTodayWird(store.db, now))!;
    expect(wird.todo.map((page) => page.page)).not.toContain(first.page);
    expect(wird.todo.map((page) => page.page)).not.toContain(second.page);
    const third = wird.todo[0].page;
    expect(await firstDuePageOn(store.db, TODAY, { now })).toEqual({
      page: third,
      surah: third === 1 ? 1 : third <= 11 ? 2 : 3,
      pages: wird.todo.length,
    });
  });

  it("forecasts a later date as the list loadTodayWird builds on that date", async () => {
    await writeHifzPlan(store.db, PLAN);
    await declareMemorizedPages(store.db, {
      pages: Array.from({ length: 20 }, (_, index) => index + 1),
      cycleDays: 10,
      now: atLocalTime(addDays(TODAY, -2), 600),
    });
    const now = atLocalTime(TODAY, 600);
    const dates = [1, 2, 3, 4, 5].map((days) => addDays(TODAY, days));
    const forecast = await readDuePages(store.db, dates, { now });
    expect(forecast.size).toBeGreaterThan(0);
    for (const date of dates) {
      const wird = (await loadTodayWird(store.db, atLocalTime(date, 600)))!;
      const item = forecast.get(date);
      if (wird.todo.length === 0) {
        expect(item).toBeUndefined();
        continue;
      }
      expect(item).toMatchObject({ page: wird.todo[0].page, pages: wird.todo.length });
    }
  });
});
