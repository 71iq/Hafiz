import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { applyPreset, DEFAULT_HIFZ_PLAN, presetOf, writeHifzPlan, readHifzPlan } from "@/lib/hifz/plan";
import { observePace, confirmPace } from "@/lib/engagement/pace";
import { writeSettingsLock } from "@/lib/engagement/settings-lock";
let store: OutboxDatabase;
beforeEach(async () => {
  store = await openOutboxDatabase();
});
afterEach(async () => {
  await store.close();
});

it("restores just the changed pace and preserves a more recent reminder anchor", async () => {
  const small = { ...DEFAULT_HIFZ_PLAN, newPerDay: 0.5 };
  const large = { ...small, newPerDay: 1 };
  await writeHifzPlan(store.db, small);
  expect(await observePace(store.db, small, false)).toBeNull();
  await writeHifzPlan(store.db, large);
  const review = await observePace(store.db, large, false);
  expect(review?.field).toBe("newPerDay");
  await confirmPace(store.db, review!, false);
  const anchor = { kind: "clock" as const, minutes: 720 };
  await writeHifzPlan(store.db, { ...large, anchor });
  expect(await confirmPace(store.db, review!, true)).toBe(true);
  expect(await readHifzPlan(store.db)).toMatchObject({ newPerDay: 0.5, anchor });
});

it("honors the lock, a concurrent edit, and a strict 50 percent threshold", async () => {
  let plan = { ...DEFAULT_HIFZ_PLAN, method: "review_only" as const, cycleDays: 30 };
  await writeHifzPlan(store.db, plan);
  await observePace(store.db, plan, true);
  plan = { ...plan, cycleDays: 20 };
  await writeHifzPlan(store.db, plan);
  expect(await observePace(store.db, plan, true)).toBeNull();
  plan = { ...plan, cycleDays: 10 };
  await writeHifzPlan(store.db, plan);
  const review = await observePace(store.db, plan, true);
  expect(review?.field).toBe("cycleDays");
  await writeSettingsLock(store.db, true);
  expect(await confirmPace(store.db, review!, true)).toBe(false);
  await writeSettingsLock(store.db, false);
  await writeHifzPlan(store.db, { ...plan, cycleDays: 12 });
  expect(await confirmPace(store.db, review!, true)).toBe(false);
  expect((await readHifzPlan(store.db))?.cycleDays).toBe(12);
});

it("restores every field of the smaller preset after a preset-to-preset raise", async () => {
  const adult = applyPreset(DEFAULT_HIFZ_PLAN, "part_time_adult");
  const fullTime = applyPreset(adult, "full_time");
  await writeHifzPlan(store.db, adult);
  expect(await observePace(store.db, adult, false)).toBeNull();
  await writeHifzPlan(store.db, fullTime);
  const review = await observePace(store.db, fullTime, false);
  expect(review?.field).toBe("newPerDay");
  const anchor = { kind: "clock" as const, minutes: 1200 };
  await writeHifzPlan(store.db, { ...fullTime, anchor });
  expect(await confirmPace(store.db, review!, true)).toBe(true);
  const saved = await readHifzPlan(store.db);
  expect(saved).toMatchObject({
    newPerDay: adult.newPerDay,
    cycleDays: adult.cycleDays,
    recentDays: adult.recentDays,
    recentEvery: adult.recentEvery,
    dailyBudgetMin: adult.dailyBudgetMin,
    anchor,
  });
  expect(presetOf(saved!)).toBe("part_time_adult");
  // The restored pace is the new baseline: no second offer.
  expect(await observePace(store.db, saved!, false)).toBeNull();
});

it("flags a standard plan's revision cycle shortened by more than a third, new pace unchanged (6.11)", async () => {
  let plan = { ...DEFAULT_HIFZ_PLAN, cycleDays: 30 };
  await writeHifzPlan(store.db, plan);
  expect(await observePace(store.db, plan, false)).toBeNull();
  plan = { ...plan, cycleDays: 20 };
  await writeHifzPlan(store.db, plan);
  expect(await observePace(store.db, plan, false)).toBeNull();
  plan = { ...plan, cycleDays: 10 };
  await writeHifzPlan(store.db, plan);
  const review = await observePace(store.db, plan, false);
  expect(review?.field).toBe("cycleDays");
  expect(await confirmPace(store.db, review!, true)).toBe(true);
  expect((await readHifzPlan(store.db))?.cycleDays).toBe(20);
});
