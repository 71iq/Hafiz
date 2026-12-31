import type { EngagementTimes } from "@/lib/engagement/clock";
import type { TimingStart } from "@/lib/engagement/timing";
import { diffDays, type LocalDate } from "@/lib/habit/dates";
import type { DayClock } from "@/lib/notifications/clock";

const MINUTE = 60_000;
export type RoutineWindow = Readonly<{ center: Date; from: Date; until: Date; strong: boolean }>;
export type RoutineFor = (date: LocalDate) => RoutineWindow | null;

type Sample = { age: number; minute: number; weight: number };

function total(rows: Sample[]) {
  return rows.reduce((sum, row) => sum + row.weight, 0);
}

/** Work in wall minutes, or signed minutes from each day's prayer anchor. Never average two shifts. */
export function practiceRoutine(
  starts: readonly TimingStart[],
  clock: DayClock,
  date: LocalDate,
  prayerAnchor?: (day: LocalDate) => number | null,
): RoutineWindow | null {
  const target = prayerAnchor ? prayerAnchor(date) : 0;
  if (target === null) return null;
  const byDate = new Map<LocalDate, number>();
  for (const start of starts) {
    const age = diffDays(start.date, date);
    if (age < 1 || age > 42 || !Number.isFinite(start.at.getTime())) continue;
    byDate.set(start.date, Math.min(start.minutes, byDate.get(start.date) ?? Infinity));
  }
  const rows: Sample[] = [];
  for (const [day, minute] of byDate) {
    const base = prayerAnchor ? prayerAnchor(day) : 0;
    if (base === null) continue;
    const age = diffDays(day, date);
    rows.push({ age, minute: minute - base, weight: 2 ** (-age / 14) * (age % 7 === 0 ? 2 : 1) });
  }
  if (rows.length < 4) return null;
  rows.sort((a, b) => a.age - b.age);
  const same = rows.filter((r) => r.age % 7 === 0);
  const weekly = same.length >= 4;
  const pool = weekly ? same : rows;
  const weight = total(pool);
  let seen = 0;
  const mid = [...pool].sort((a, b) => a.minute - b.minute).find((r) => (seen += r.weight) >= weight / 2);
  if (!mid) return null;
  const close = (r: Sample) => Math.abs(r.minute - mid.minute) <= 60;
  const support = pool.filter(close);
  const share = total(support) / weight;
  if (support.length < 4 || share < 0.6 || !rows.some((r) => r.age <= 7 && close(r)) || !pool.slice(0, 3).some(close))
    return null;
  const confidence = Math.min(1, rows.length / 14) * share;
  const minute = target + mid.minute;
  const center = clock.at(date, minute);
  if (clock.dateOf(center) !== date || clock.minutesOf(center) !== minute) return null;
  return {
    center,
    from: new Date(center.getTime() - Math.round(30 * confidence) * MINUTE),
    until: new Date(center.getTime() + 45 * MINUTE),
    strong: confidence >= 0.7 && support.length >= (weekly ? 4 : 7),
  };
}

export function awakeRoutine(window: RoutineWindow | null | undefined, times: EngagementTimes): RoutineWindow | null {
  if (!window) return null;
  const from = new Date(Math.max(+times.wokeAt, +window.from));
  const until = new Date(Math.min(+times.sleepDayAt, +times.endsAt, +window.until));
  return window.center >= from && window.center < until && +until - +from >= 15 * MINUTE
    ? { ...window, from, until }
    : null;
}

export function inRoutine(window: RoutineWindow | null | undefined, at: Date): boolean {
  return !!window && at >= window.from && at < window.until;
}

export function routinePose(window: RoutineWindow, clock: Pick<DayClock, "minutesOf">) {
  const morning = clock.minutesOf(window.center) < 12 * 60;
  if (window.strong === morning) return "warm";
  return window.strong ? "hopeful" : "curious";
}
