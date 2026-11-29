/**
 * Engagement spec v4, D-57 and 3.9: premise arcs. Some Zayt premises move on as Zayt grows, so a line
 * that belongs to an earlier stage of the story leaves the eligible set before the weights apply.
 *
 * The stage is the lifetime tier (D-35), which counts wird days and never falls, so the arc never
 * runs backwards and needs no stored state of its own:
 * - The borrowed stopwatch: Zayt has "no idea how it works" until tier 3, when Home's growth note
 *   says "I can read the stopwatch now" (home.grow.3).
 *
 * The rehearsed spin needs no entry: its rehearsal lines (notifTFwEveZ2, notifTFwEveZ5,
 * notifTMileZ1, home.z.eve2, home.z.eve4) are milestone-eve lines by their own predicates, so they
 * show only inside a milestone window and never on the day the spin is performed.
 */
export type ArcStage = Readonly<{ lifetimeTier: number }>;

const ARC_RULES: Readonly<Record<string, (stage: ArcStage) => boolean>> = {
  notifTGainZ4: (stage) => stage.lifetimeTier < 3,
};

/** Whether a line fits the arc's stage. A line outside every arc always fits. */
export function premiseArcAllows(key: string, stage: ArcStage | null): boolean {
  const rule = ARC_RULES[key];
  return rule === undefined || stage === null || rule(stage);
}

/** The keys an arc governs, for tests. */
export const ARC_KEYS: readonly string[] = Object.keys(ARC_RULES);
