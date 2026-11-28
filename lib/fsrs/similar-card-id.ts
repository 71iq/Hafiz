/** The Book and Day of Gathering groups used to share these study-card IDs. Keep each ayah's scheduling history. */
export const DOUBT_GROUP = "nq-sim-f0eff098a17d5a";
export const BOOK_GROUP = DOUBT_GROUP + "-kitab";
const BOOK_SLOTS = new Set([0, 5, 9]); // 2:2, 10:37, 32:2

export function similarRefGroup(groupId: string, sortOrder: number): string {
  return groupId === DOUBT_GROUP && BOOK_SLOTS.has(sortOrder) ? BOOK_GROUP : groupId;
}

export function similarCardId(kind: string, groupId: string, sortOrder: number): string {
  const sourceGroup = groupId === BOOK_GROUP ? DOUBT_GROUP : groupId;
  return `${kind === "tail" ? "similar-tail" : "mutashabihat"}:${sourceGroup}:${sortOrder}`;
}

/** Resolve a saved study-card ID to its current group in the bundled database. */
export function parseSimilarCardId(id: string) {
  const match = /^(mutashabihat|similar-tail):([^:]+):(\d+)$/.exec(id);
  if (!match) return null;
  const sortOrder = Number(match[3]);
  return { groupId: similarRefGroup(match[2], sortOrder), sortOrder };
}
