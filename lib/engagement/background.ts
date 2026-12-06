import type { AppDatabase } from "@/lib/database/types";
import { acquireEngagementLock, releaseEngagementLock } from "@/lib/engagement/lock";

/**
 * Engagement 3.13, D-19: the periodic engagement work. Its name and daily interval are also in
 * android/app/src/main/java/com/anonymous/hafiz/EngagementWork.kt, which registers it natively at
 * every process start so the work exists after an update or a reboot before JavaScript runs.
 */
export const ENGAGEMENT_TASK = "hafiz-engagement-periodic";
/** 3.13: once a day. */
export const DAILY_INTERVAL_MINUTES = 24 * 60;
/** 3.13: every 2 hours while any link exists, so a cheer reaches the next reminder (3.17). */
export const LINKED_INTERVAL_MINUTES = 120;

/** 3.13: the interval to ask Android for. It enforces at least 15 minutes and may defer the work. */
export function backgroundIntervalMinutes(linkCount: number): number {
  return linkCount > 0 ? LINKED_INTERVAL_MINUTES : DAILY_INTERVAL_MINUTES;
}

/**
 * One run's steps, in order. Each is independent: one that fails is logged and the rest still run, so
 * a failed pull never keeps the reminders or the widget from being rebuilt.
 * - pull: habit days when signed in and online;
 * - settle: the idempotent settle pass, which writes grace, rest-day and earn-back rows, never a wird day;
 * - links: posts the settled days to each link and pulls cheers and "Kept today" (6.9, 3.17);
 * - study: a participant's records for finished study days, after the settle pass (9.4, WP-23);
 * - copyPacks: at most a weekly check for new copy packs (D-38), before the replan that uses them;
 * - replan: the 14-day reminder plan;
 * - publishWidget: the 7-day widget timeline;
 * - prune: the engagement log past its retention (the reminder run prunes its own log).
 */
export type BackgroundSteps = Readonly<{
  pull: () => Promise<unknown>;
  settle: () => Promise<unknown>;
  links: () => Promise<unknown>;
  study: () => Promise<unknown>;
  copyPacks: () => Promise<unknown>;
  replan: () => Promise<unknown>;
  publishWidget: () => Promise<unknown>;
  prune: () => Promise<unknown>;
}>;

export type BackgroundStep = keyof BackgroundSteps;
const ORDER: readonly BackgroundStep[] = [
  "pull",
  "settle",
  "links",
  "study",
  "copyPacks",
  "replan",
  "publishWidget",
  "prune",
];

export type BackgroundRun = Readonly<
  | { outcome: "busy" }
  | { outcome: "done"; failed: readonly BackgroundStep[] }
>;

/**
 * 3.13: runs the steps under the engagement lock that foreground replans share. While another owner
 * holds it, a replan is already under way, so this run ends as `busy` and the next one catches up.
 * The lock is renewed before each step, so a slow pull never lets it expire under a later step.
 * The pull comes before the settle pass, so a day kept on another device is never taken for a gap.
 */
export async function runEngagementBackgroundWork(
  db: AppDatabase,
  steps: BackgroundSteps,
  { owner, clock = () => new Date() }: { owner: string; clock?: () => Date },
): Promise<BackgroundRun> {
  if (!(await acquireEngagementLock(db, owner, clock()))) return { outcome: "busy" };
  const failed: BackgroundStep[] = [];
  try {
    for (const step of ORDER) {
      await acquireEngagementLock(db, owner, clock()).catch(() => false);
      try {
        await steps[step]();
      } catch (error) {
        failed.push(step);
        console.warn(`[Engagement] Background ${step} failed:`, error);
      }
    }
  } finally {
    await releaseEngagementLock(db, owner).catch(() => undefined);
  }
  return { outcome: "done", failed };
}
