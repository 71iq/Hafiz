import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { DEFAULT_HIFZ_PLAN, writeHifzPlan, readHifzPlan } from "@/lib/hifz/plan";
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
