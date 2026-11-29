import type { DatabaseExecutor } from "@/lib/database/types";

/**
 * Same target, cue shown on the front, location label, preceding context, question and answer.
 * The two groups still supply different comparisons. For a new card, use the wider group,
 * then source order for ties. Each pair is checked against the bundled content in the corpus test.
 */
const matchingPairs = [
  ["mutashabihat:nq-sim-500ead84790e9c:0", "mutashabihat:nq-sim-867f677901c784:0"], // 2:5
  ["mutashabihat:nq-sim-dc4a25143dc797:0", "mutashabihat:nq-sim-7547a708ee54b4:0"], // 2:54
  ["mutashabihat:nq-sim-dc4a25143dc797:1", "mutashabihat:nq-sim-7547a708ee54b4:1"], // 2:67
  ["mutashabihat:nq-sim-dc4a25143dc797:2", "mutashabihat:nq-sim-7547a708ee54b4:2"], // 5:20
  ["mutashabihat:nq-sim-0f0d0181f3e483:0", "mutashabihat:nq-sim-f3bf9fc5f39d2a:0"], // 6:8
  ["mutashabihat:nq-sim-500ead84790e9c:2", "mutashabihat:nq-sim-7d0576c830de2e:3"], // 7:8
  ["mutashabihat:nq-sim-3b15a42582e9cc:0", "mutashabihat:nq-sim-28ab3779824ba8:0"], // 10:1
  ["mutashabihat:nq-sim-afc5c95afebb48:2", "mutashabihat:nq-sim-20ac36ca616b34:2"], // 11:29
  ["mutashabihat:nq-sim-afc5c95afebb48:3", "mutashabihat:nq-sim-20ac36ca616b34:1"], // 11:51
  ["mutashabihat:nq-sim-dc4a25143dc797:4", "mutashabihat:nq-sim-7547a708ee54b4:3"], // 14:6
  ["mutashabihat:nq-sim-3b15a42582e9cc:2", "mutashabihat:nq-sim-5cc5faf35301bf:0"], // 15:1
  ["mutashabihat:nq-sim-443352ad2eb071:0", "mutashabihat:nq-sim-e8c72293bd68e4:0"], // 17:41
  ["mutashabihat:nq-sim-443352ad2eb071:2", "mutashabihat:nq-sim-e8c72293bd68e4:1"], // 18:54
  ["mutashabihat:nq-sim-5792b291f196ee:2", "mutashabihat:nq-sim-b6f3796495a51e:0"], // 18:110
  ["mutashabihat:nq-sim-5792b291f196ee:3", "mutashabihat:nq-sim-b6f3796495a51e:1"], // 21:108
  ["mutashabihat:nq-sim-f7958bebaa48dd:5", "mutashabihat:nq-sim-904c3dd6668d2f:3"], // 24:21
  ["mutashabihat:nq-sim-500ead84790e9c:8", "mutashabihat:nq-sim-867f677901c784:1"], // 31:5
  ["mutashabihat:nq-sim-5792b291f196ee:5", "mutashabihat:nq-sim-b6f3796495a51e:2"], // 41:6
  ["mutashabihat:nq-sim-6c39f977da81a5:5", "mutashabihat:nq-sim-75ba51286a04ce:5"], // 50:38
  ["mutashabihat:nq-sim-f76e6ee47fecc6:2", "mutashabihat:nq-sim-b9da6d2ae3ad54:0"], // 55:56
  ["mutashabihat:nq-sim-500ead84790e9c:9", "mutashabihat:nq-sim-9f737df9659f08:0"], // 59:9
  ["mutashabihat:nq-sim-dc4a25143dc797:5", "mutashabihat:nq-sim-7547a708ee54b4:4"], // 61:5
  ["mutashabihat:nq-sim-500ead84790e9c:10", "mutashabihat:nq-sim-9f737df9659f08:1"], // 64:16
] as const;

const preferredIds = new Map<string, string>();
const counterparts = new Map<string, string>();
for (const [preferred, other] of matchingPairs) {
  preferredIds.set(other, preferred);
  counterparts.set(preferred, other);
  counterparts.set(other, preferred);
}

export function recallTaskId(cardId: string): string {
  return preferredIds.get(cardId) ?? cardId;
}

export function matchingRecallId(cardId: string): string | undefined {
  return counterparts.get(cardId);
}

/**
 * Either source group can qualify the same recall. Reuse an existing scheduling row, even
 * when only the other group's partner qualified. Reading the mapping leaves grades, settings
 * and sync identities intact on older installations. When both rows exist, use the last one
 * the learner acted on. A newer empty row created by an older client cannot reset a review.
 */
export async function resolveRecallCardIds(db: DatabaseExecutor, sourceIds: string[]): Promise<string[]> {
  const paired = new Set<string>();
  for (const id of sourceIds) {
    const other = matchingRecallId(id);
    if (other) {
      paired.add(id);
      paired.add(other);
    }
  }
  if (!paired.size) return sourceIds;
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM study_cards
      WHERE deck_id = 'default-mutashabihat' AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))
      ORDER BY (last_review IS NOT NULL OR reps > 0 OR marked_at IS NOT NULL
                OR suspended_at IS NOT NULL OR buried_until IS NOT NULL OR updated_at <> created_at) DESC,
               julianday(updated_at) DESC, julianday(last_review) DESC, id`,
    [JSON.stringify([...paired])],
  );
  const existing = new Map<string, string>();
  for (const { id } of rows) {
    const task = recallTaskId(id);
    if (!existing.has(task)) existing.set(task, id);
  }
  const tasks = new Set(sourceIds.map(recallTaskId));
  return [...tasks].map(task => existing.get(task) ?? task);
}
