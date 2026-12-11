import type { AppDatabase, DatabaseExecutor } from "@/lib/database/types";
import { putUserSetting } from "@/lib/database/user-settings";
import { insertNewStudyCardsBatch } from "@/lib/fsrs/queries";
import { REVIEW_LEARN_AHEAD_MS } from "@/lib/fsrs/review-transition";
import { State } from "@/lib/fsrs/scheduler";
import { fsrs } from "ts-fsrs";
import type { StudyCardRow } from "@/lib/fsrs/types";
import { addDays, atLocalTime, localDateOf, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { buildDailyPlan, type DailyPlan, type PlanPage } from "@/lib/hifz/daily-plan";
import { readUserSettings } from "@/lib/database/setting-reads";
import { HIFZ_PLAN_KEY, isStudyDay, parseHifzPlan, type HifzPlan } from "@/lib/hifz/plan";
import { storedTier, tierFor, type GradeEvent, type PageHistory, type Tier } from "@/lib/hifz/tiers";
import { compareSyncTimestamps } from "@/lib/database/sync-timestamps";
import { chunkCardPrefix, HIFZ_PAGES_DECK_ID, isValidPage, pageCardId, parsePageUnit } from "@/lib/hifz/units";

/** PLN-05 seeds: 30 minutes per new page and 3 per review page, then learned per user. */
const SEED_MINUTES_PER_NEW_PAGE = 30;
const SEED_MINUTES_PER_REVIEW_PAGE = 3;
const T_NEW_KEY = "hifz_t_new";
export const T_REV_KEY = "hifz_t_rev";

const retrievabilityScheduler = fsrs();
const FSRS_DECAY = -retrievabilityScheduler.parameters.w[20];
const FSRS_FACTOR = Math.round((Math.exp(Math.pow(FSRS_DECAY, -1) * Math.log(0.9)) - 1) * 1e8) / 1e8;
const DAY_MS = 86_400_000;

/**
 * Exact FSRS forgetting-curve retrievability matching `fsrs().get_retrievability(card, now, false)`
 * without allocating Date objects, cloning 10-field card payloads, or reading Proxy parameters.
 */
export function retrievabilityFromFields(
  state: number,
  stability: number,
  lastReviewMs: number,
  nowMs: number,
): number | null {
  if (!Number.isFinite(lastReviewMs) || !Number.isFinite(nowMs)) return null;
  if (state === State.New) return 0;
  const elapsedDays = Math.max(Math.floor((nowMs - lastReviewMs) / DAY_MS), 0);
  const s = Math.round(stability * 1e8) / 1e8;
  const r = Math.pow(1 + (FSRS_FACTOR * elapsedDays) / s, FSRS_DECAY);
  return Math.round(r * 1e8) / 1e8;
}

export type PageCard = Readonly<{
  row: StudyCardRow;
  page: number;
  history: PageHistory;
  tier: Tier;
}>;

async function readPageRows(db: DatabaseExecutor): Promise<StudyCardRow[]> {
  return db.getAllAsync<StudyCardRow>(
    `SELECT * FROM study_cards
      WHERE deck_id = ? AND id >= 'page:' AND id < 'page;' AND deleted_at IS NULL AND suspended_at IS NULL
      ORDER BY id`,
    [HIFZ_PAGES_DECK_ID],
  );
}

/** Passing chunk grades by page, each page's keyed by the grade's instant, with its stored local date. */
type MemorizePasses = ReadonlyMap<number, ReadonlyMap<number, LocalDate>>;

/**
 * The passing chunk grades of the given pages, or of every page. A page was memorized as new lines
 * in the app only when one of these grades created its page card: the chunk that completed the page
 * passed, and the page card was created in that grade's transaction with the same instant (SBQ-02).
 * Every other page card was declared, in setup or My memorization, even when some of its lines have
 * chunk cards: a failed chunk, or a passing chunk that did not complete the page, is no fluent check
 * of the page. The grade's stored local date is the page's fluent date, so later travel does not
 * move it.
 */
async function readMemorizePasses(db: DatabaseExecutor, onlyPages?: readonly number[]): Promise<MemorizePasses> {
  // A grade reads only its own pages' chunk logs, through the card id index; the full scan is for
  // loading every page. Each page's chunk ids sort between its prefix and the prefix with ':' raised to ';'.
  const ranges = onlyPages?.map((page) => {
    const prefix = chunkCardPrefix(page);
    return [prefix, `${prefix.slice(0, -1)};`] as const;
  });
  if (ranges?.length === 0) return new Map();
  const filter = ranges
    ? `(${ranges.map(() => "(card_id >= ? AND card_id < ?)").join(" OR ")})`
    : "(card_id >= 'chunk:' AND card_id < 'chunk;')";
  const rows = await db.getAllAsync<{ card_id: string; reviewed_at: string; local_date: LocalDate | null }>(
    `SELECT card_id, reviewed_at, local_date FROM study_log WHERE ${filter} AND rating >= 3`,
    ranges?.flatMap(([from, to]) => [from, to]) ?? [],
  );
  const passes = new Map<number, Map<number, LocalDate>>();
  for (const row of rows) {
    const unit = parsePageUnit(row.card_id);
    const instant = Date.parse(row.reviewed_at);
    if (unit?.kind !== "chunk" || !Number.isFinite(instant)) continue;
    const byInstant = passes.get(unit.page) ?? new Map<number, LocalDate>();
    byInstant.set(instant, row.local_date ?? localDateOf(new Date(instant)));
    passes.set(unit.page, byInstant);
  }
  return passes;
}

async function readPageGrades(db: DatabaseExecutor): Promise<Map<string, GradeEvent[]>> {
  return gradesByCard(
    await db.getAllAsync<{ card_id: string; rating: number; local_date: LocalDate | null; reviewed_at: string }>(
      "SELECT card_id, rating, local_date, reviewed_at FROM study_log WHERE card_id >= 'page:' AND card_id < 'page;' ORDER BY card_id, reviewed_at",
    ),
  );
}

/**
 * Each card's grades in the order they happened. Stored timestamps can carry different offsets after
 * sync, so the order is by instant, never by the text: "10:00+02:00" comes before "08:10Z".
 */
function gradesByCard(
  rows: readonly { card_id: string; rating: number; local_date: LocalDate | null; reviewed_at: string }[],
): Map<string, GradeEvent[]> {
  type BucketItem = {
    row: { card_id: string; rating: number; local_date: LocalDate | null; reviewed_at: string };
    at: number;
  };
  const buckets = new Map<string, { items: BucketItem[]; sorted: boolean }>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.rating < 1 || row.rating > 4) continue;
    const at = Date.parse(row.reviewed_at);
    let bucket = buckets.get(row.card_id);
    if (!bucket) {
      bucket = { items: [{ row, at }], sorted: true };
      buckets.set(row.card_id, bucket);
    } else {
      const prev = bucket.items[bucket.items.length - 1];
      if (bucket.sorted && !(prev.at < at || (prev.at === at && compareSyncTimestamps(prev.row.reviewed_at, row.reviewed_at) <= 0))) {
        bucket.sorted = false;
      }
      bucket.items.push({ row, at });
    }
  }
  const grades = new Map<string, GradeEvent[]>();
  for (const [cardId, bucket] of buckets) {
    if (!bucket.sorted) {
      bucket.items.sort((a, b) => a.at - b.at || compareSyncTimestamps(a.row.reviewed_at, b.row.reviewed_at));
    }
    const list: GradeEvent[] = new Array(bucket.items.length);
    for (let i = 0; i < bucket.items.length; i++) {
      const { row } = bucket.items[i];
      list[i] = { date: row.local_date ?? localDateOf(new Date(row.reviewed_at)), rating: row.rating as GradeEvent["rating"] };
    }
    grades.set(cardId, list);
  }
  return grades;
}

/**
 * The derived tier of a few page cards (TIER-01), reading only their own history. For checks that
 * run inside a grade, where loading every page would cost a read of the whole review log.
 */
export async function derivePageTiers(
  db: DatabaseExecutor,
  cardIds: readonly string[],
  { today, plan }: { today: LocalDate; plan: Pick<HifzPlan, "recentDays"> },
): Promise<Map<string, Tier>> {
  const tiers = new Map<string, Tier>();
  if (cardIds.length === 0) return tiers;
  const placeholders = cardIds.map(() => "?").join(", ");
  const [rows, passes, logs] = await Promise.all([
    db.getAllAsync<StudyCardRow>(`SELECT * FROM study_cards WHERE id IN (${placeholders}) AND deleted_at IS NULL`, [...cardIds]),
    readMemorizePasses(db, pagesOf(cardIds)),
    db.getAllAsync<{ card_id: string; rating: number; local_date: LocalDate | null; reviewed_at: string }>(
      `SELECT card_id, rating, local_date, reviewed_at FROM study_log WHERE card_id IN (${placeholders})`,
      [...cardIds],
    ),
  ]);
  const grades = gradesByCard(logs);
  for (const row of rows) {
    const unit = parsePageUnit(row.id);
    if (unit?.kind !== "page") continue;
    tiers.set(row.id, tierFor(pageHistory(row, unit.page, passes, grades), today, plan));
  }
  return tiers;
}

/** The page numbers of page card ids. */
function pagesOf(cardIds: readonly string[]): number[] {
  const pages = new Set<number>();
  for (const id of cardIds) {
    const unit = parsePageUnit(id);
    if (unit?.kind === "page") pages.add(unit.page);
  }
  return [...pages];
}

/**
 * A page card's history. It came from new memorization only when a passing chunk grade of its page has the
 * card's creation instant (see readMemorizePasses); otherwise it was declared and stays declared.
 */
function pageHistory(row: StudyCardRow, page: number, passes: MemorizePasses, grades: Map<string, GradeEvent[]>): PageHistory {
  const created = Date.parse(row.created_at);
  const firstFluentDate = Number.isFinite(created) ? (passes.get(page)?.get(created) ?? null) : null;
  const own = grades.get(row.id) ?? [];
  // UNIT-02: a card with a last review but no grades of its own started from its reviewed ayah cards.
  const fromAyahReviews = firstFluentDate === null && own.length === 0 && row.last_review !== null;
  return { declared: firstFluentDate === null && !fromAyahReviews, firstFluentDate, fromAyahReviews, grades: own };
}

/**
 * One page card as it is now, with its history and derived tier (TIER-01), read with the caller's
 * executor. A grade reads it inside its own transaction, since sync can merge reviews from another
 * device after the screen loaded the page. Null when the card is gone.
 */
export async function loadPageCard(
  db: DatabaseExecutor,
  cardId: string,
  { today, plan }: { today: LocalDate; plan: Pick<HifzPlan, "recentDays"> },
): Promise<PageCard | null> {
  const unit = parsePageUnit(cardId);
  if (unit?.kind !== "page") return null;
  const [row, passes, logs] = await Promise.all([
    db.getFirstAsync<StudyCardRow>("SELECT * FROM study_cards WHERE id = ? AND deleted_at IS NULL", [cardId]),
    readMemorizePasses(db, [unit.page]),
    db.getAllAsync<{ card_id: string; rating: number; local_date: LocalDate | null; reviewed_at: string }>(
      "SELECT card_id, rating, local_date, reviewed_at FROM study_log WHERE card_id = ?",
      [cardId],
    ),
  ]);
  if (!row) return null;
  const history = pageHistory(row, unit.page, passes, gradesByCard(logs));
  return { row, page: unit.page, history, tier: tierFor(history, today, plan) };
}

/** Every page card with its derived tier (TIER-01). The tier is recomputed from history, never read from the cache. */
export async function loadPageCards(db: DatabaseExecutor, { today, plan }: { today: LocalDate; plan: HifzPlan }): Promise<PageCard[]> {
  const rows = await readPageRows(db);
  if (rows.length === 0) return [];
  const [passes, grades] = await Promise.all([readMemorizePasses(db), readPageGrades(db)]);
  const cards: PageCard[] = [];
  for (const row of rows) {
    const unit = parsePageUnit(row.id);
    if (!unit || unit.kind !== "page") continue;
    const history = pageHistory(row, unit.page, passes, grades);
    cards.push({ row, page: unit.page, history, tier: tierFor(history, today, plan) });
  }
  return cards;
}

function retrievability(row: StudyCardRow, nowMs: number): number | null {
  if (!row.last_review) return null;
  return retrievabilityFromFields(row.state, row.stability, Date.parse(row.last_review), nowMs);
}

/**
 * MST-01: a page counts as memorized when it is recent or long-term and its last graded review was Good
 * or better. Declared pages count once their first check passes. Home, Progress and the board use
 * this one definition.
 */
export function isMemorized(card: PageCard): boolean {
  if (card.tier === "new" || card.tier === "long_term.unverified") return false;
  const last = card.history.grades[card.history.grades.length - 1];
  // Until the page's own first grade decides, the graded recitation that made the page counts: the
  // passing chunk grade that completed it in new memorization, or the reviewed ayah cards it was made from.
  if (last === undefined) return card.history.fromAyahReviews === true || card.history.firstFluentDate !== null;
  return last.rating >= 3;
}

export function toPlanPage(card: PageCard, today: LocalDate, now: Date): PlanPage {
  const grades = card.history.grades;
  // Grades are chronologically sorted; scan backward in O(1) instead of filtering/allocating.
  let lastBeforeToday: LocalDate | null = null;
  let reviewedToday = false;
  for (let i = grades.length - 1; i >= 0; i -= 1) {
    const d = grades[i].date;
    if (d === today) {
      reviewedToday = true;
    } else if (d < today) {
      lastBeforeToday = d;
      break;
    }
  }
  // UNIT-02: a page made from its reviewed ayah cards was last reviewed with them, so its long-term floor
  // counts from that date instead of treating it as never reviewed.
  const ayahReviewed =
    lastBeforeToday === null && card.history.fromAyahReviews && card.row.last_review
      ? localDateOf(new Date(card.row.last_review))
      : null;
  return {
    cardId: card.row.id,
    page: card.page,
    tier: card.tier,
    lastReviewDate: lastBeforeToday !== null ? lastBeforeToday : ayahReviewed && ayahReviewed <= today ? ayahReviewed : null,
    reviewedToday,
    dueDate: localDateOf(new Date(card.row.due)),
    retrievability: retrievability(card.row, now.getTime()),
  };
}

function parseMinutesPerPage(values: ReadonlyMap<string, string>): { newPage: number; reviewPage: number } {
  const valid = (raw: string | undefined, fallback: number) => {
    const value = raw === undefined ? NaN : Number(raw);
    return value && Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return {
    newPage: valid(values.get(T_NEW_KEY), SEED_MINUTES_PER_NEW_PAGE),
    reviewPage: valid(values.get(T_REV_KEY), SEED_MINUTES_PER_REVIEW_PAGE),
  };
}

/** PLN-05: minutes per new and per review page, learned per user, else the seeds. */
export async function readMinutesPerPage(db: DatabaseExecutor): Promise<{ newPage: number; reviewPage: number }> {
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    "SELECT key, value FROM user_settings WHERE key IN (?, ?)",
    [T_NEW_KEY, T_REV_KEY],
  );
  return parseMinutesPerPage(new Map(rows.map((row) => [row.key, row.value])));
}

/**
 * A page card on a learning or relearning step that is due now, within the learn-ahead window the
 * session requeue and the flashcard queues use (REVIEW_LEARN_AHEAD_MS). A page graded Again today is
 * on such a step (10 minutes for recent and long-term), so it comes back the same day.
 */
function learningStepDue(row: StudyCardRow, now: Date): boolean {
  return (
    (row.state === State.Learning || row.state === State.Relearning) &&
    Date.parse(row.due) <= now.getTime() + REVIEW_LEARN_AHEAD_MS
  );
}

const TODAY_PLAN_KEY = "device_hifz_today_plan";

/** Today's page list as first built on this device, for the recitation unit it was built under. */
type TodaySnapshot = { date: LocalDate; ids: string[]; newLines: number; unit: HifzPlan["unit"] | null };

function parseSnapshot(value: string | undefined): TodaySnapshot | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (typeof parsed?.date !== "string" || !Array.isArray(parsed.ids) || typeof parsed.newLines !== "number") return null;
    return {
      date: parsed.date,
      ids: parsed.ids.filter((id: unknown): id is string => typeof id === "string"),
      newLines: parsed.newLines,
      unit: typeof parsed.unit === "string" ? parsed.unit : null,
    };
  } catch {
    return null;
  }
}

/**
 * The lines covered by passed chunks, counting each page line once. Two devices can pass
 * overlapping chunks of a page, such as lines 1-4 and 1-6, which cover 6 lines, not 10.
 */
export function passedLineCount(chunkIds: readonly string[]): number {
  const lines = new Set<string>();
  for (const id of chunkIds) {
    const unit = parsePageUnit(id);
    if (unit?.kind !== "chunk") continue;
    for (let line = unit.fromLine; line <= unit.toLine; line += 1) lines.add(`${unit.page}:${line}`);
  }
  return lines.size;
}

export type TodayWird = Readonly<{
  plan: HifzPlan;
  daily: DailyPlan;
  /**
   * Pages still to review today, in order: the day's planned pages not reviewed yet, then pages
   * reviewed today whose learning or relearning step is due (see learningStepDue). Those stay in done.
   */
  todo: readonly PlanPage[];
  /** Pages reviewed today. A page stays here while a learning step brings it back into todo. */
  done: readonly PlanPage[];
  /** Pages in today's wird, each counted once: done, plus planned pages not reviewed yet. */
  total: number;
  /** When the next learning step of a page reviewed today comes due later today, or null. */
  nextStepAt: Date | null;
  newLines: number;
  remainingMinutes: number;
  minutesPerReviewPage: number;
  minutesPerNewPage: number;
  memorizedPages: number;
  /** Lines whose fluent check passed today. */
  memorizeLinesToday: number;
  /** Every page card with its tier, so callers do not read the review history again. */
  cards: readonly PageCard[];
  /** Today's new memorization is done: the lines passed today reach the day's allocation. */
  memorizeDoneToday: boolean;
}>;

/**
 * PLN-02: new memorization is open today only on a day with new lines and without a review backlog.
 * Home offers "Memorize new lines" and the memorize screen offers a new chunk by this one rule; a
 * second look from earlier today is offered either way.
 */
export function newMemorizationOpen(wird: Pick<TodayWird, "newLines" | "daily">): boolean {
  return wird.newLines > 0 && !wird.daily.backlog;
}

/**
 * GOAL-04: review still due today, which holds back "Wird done" on Home's streak line: the pages left
 * and the half pages or seams due, or in ayah review (UNIT-02), whose list has no pages, the ayah
 * cards due. New lines and new cards stay on offer as extra (ETH-05), as on the wird card.
 */
export function reviewLeftToday(
  wird: Pick<TodayWird, "todo"> & { plan: Pick<HifzPlan, "unit"> },
  { remediationDue, ayahReviewsDue }: { remediationDue: number; ayahReviewsDue: number },
): boolean {
  return wird.todo.length + remediationDue + (wird.plan.unit === "ayah" ? ayahReviewsDue : 0) > 0;
}

/**
 * Today's wird (4.3). The page list is fixed the first time it is built each day, on this device,
 * so it does not reshuffle as pages are reviewed; a plan change applies from the next day (PLAN-01).
 * Returns null when no plan is set up.
 */
export async function loadTodayWird(
  database: AppDatabase,
  now = new Date(),
  preloadedPlan?: HifzPlan | null,
): Promise<TodayWird | null> {
  const keys = preloadedPlan !== undefined
    ? [T_NEW_KEY, T_REV_KEY, TODAY_PLAN_KEY]
    : [HIFZ_PLAN_KEY, T_NEW_KEY, T_REV_KEY, TODAY_PLAN_KEY];
  const settingValues = await readUserSettings(database, keys);
  const plan = preloadedPlan !== undefined ? preloadedPlan : parseHifzPlan(settingValues.get(HIFZ_PLAN_KEY));
  if (!plan) return null;
  const today = localDateOf(now);
  const minutes = parseMinutesPerPage(settingValues);
  const snapshotRaw = settingValues.get(TODAY_PLAN_KEY);
  const [cards, memorizeToday] = await Promise.all([
    loadPageCards(database, { today, plan }),
    database.getAllAsync<{ card_id: string }>(
      "SELECT DISTINCT card_id FROM study_log WHERE card_id >= 'chunk:' AND card_id < 'chunk;' AND local_date = ? AND rating >= 3",
      [today],
    ),
  ]);
  // UNIT-02: ayah review has no page tasks. A switch sets every page card aside, but a page card
  // still live (synced from a device that had not switched yet) stays out of the day's list too.
  const pages = plan.unit === "ayah" ? [] : cards.map((card) => toPlanPage(card, today, now));
  const daily = buildDailyPlan({
    pages,
    plan,
    today,
    studyDay: isStudyDay(plan, weekdayOf(today)),
    minutesPerNewPage: minutes.newPage,
    minutesPerReviewPage: minutes.reviewPage,
  });

  let snapshot = parseSnapshot(snapshotRaw);
  // A switch of recitation unit changes which cards are active (lib/hifz/unit-switch), so a list
  // built under another unit is built again; otherwise the list holds for the day (PLAN-01).
  if (snapshot?.date !== today || snapshot.unit !== plan.unit) {
    snapshot = { date: today, ids: daily.review.map((page) => page.cardId), newLines: daily.newLines, unit: plan.unit };
    await database.runAsync(
      "INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)",
      [TODAY_PLAN_KEY, JSON.stringify(snapshot), now.toISOString()],
    );
  }
  const linesToday = passedLineCount(memorizeToday.map((row) => row.card_id));
  const byId = new Map(pages.map((page) => [page.cardId, page]));
  const planned = snapshot.ids.flatMap((id) => {
    const page = byId.get(id);
    return page && !page.reviewedToday ? [page] : [];
  });
  // Coverage and pending steps are separate: a page reviewed today stays done for the day's share,
  // and a learning step that comes due brings it back after the planned pages, soonest due first.
  const steps = cards
    .filter((card) => learningStepDue(card.row, now))
    .sort((a, b) => Date.parse(a.row.due) - Date.parse(b.row.due) || a.page - b.page)
    .flatMap((card) => {
      const page = byId.get(card.row.id);
      return page?.reviewedToday ? [page] : [];
    });
  const todo = [...planned, ...steps];
  // The day's list counts only its own pages: a page reviewed outside it, such as the sibling page a
  // drift adds (SCH-07), keeps its credit and history but does not change the list's done count.
  const listed = new Set(snapshot.ids);
  const done = pages.filter((page) => page.reviewedToday && listed.has(page.cardId));
  // A step not due yet brings its page back later today; Home refreshes then (useTodayWird).
  const reviewedToday = new Set(pages.filter((page) => page.reviewedToday).map((page) => page.cardId));
  const nextStepAt =
    cards
      .filter(
        (card) =>
          reviewedToday.has(card.row.id) &&
          (card.row.state === State.Learning || card.row.state === State.Relearning) &&
          !learningStepDue(card.row, now) &&
          localDateOf(new Date(card.row.due)) === today,
      )
      .map((card) => new Date(card.row.due))
      .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  return {
    plan,
    daily,
    todo,
    done,
    total: done.length + planned.length,
    nextStepAt,
    newLines: snapshot.newLines,
    remainingMinutes: todo.length * minutes.reviewPage,
    minutesPerReviewPage: minutes.reviewPage,
    minutesPerNewPage: minutes.newPage,
    memorizedPages: cards.filter(isMemorized).length,
    cards,
    memorizeLinesToday: linesToday,
    // Today's new memorization is done once the lines passed today reach the day's allocation.
    memorizeDoneToday: snapshot.newLines > 0 ? linesToday >= snapshot.newLines : linesToday > 0,
  };
}

/**
 * ONB-04, SCH-04: declare pages already memorized. Each becomes a long-term page, unverified until its
 * first graded review, with first checks spread evenly over the first cycle (oldest declared first),
 * so nothing has to be tested all at once on day 1. Pages that already have a card are left alone.
 */
export async function declareMemorizedPages(
  database: AppDatabase,
  { pages, cycleDays, now = new Date() }: { pages: readonly number[]; cycleDays: number; now?: Date },
): Promise<number> {
  const unique = [...new Set(pages)].filter(isValidPage).sort((a, b) => a - b);
  if (unique.length === 0) return 0;
  const today = localDateOf(now);
  const at = now.toISOString();
  let created = 0;
  await database.withTransactionAsync(async (db) => {
    const inputs = unique.map((page, index) => {
      const offset = Math.floor((index * cycleDays) / unique.length);
      const due = atLocalTime(addDays(today, offset), 0);
      return { id: pageCardId(page), deckId: HIFZ_PAGES_DECK_ID, due, tier: storedTier("long_term.unverified"), now: at };
    });
    created = await insertNewStudyCardsBatch(db, inputs);
    // MST-04: the first long-term cycle starts on the day pages are first declared, stored as a calendar
    // date so later travel does not move it.
    if (created > 0) await ensureLongTermCycleStart(db, today);
  });
  return created;
}

/** MST-04: the synced calendar date the current long-term cycle started on. The key keeps its original name, which released apps sync. */
export const LONG_TERM_CYCLE_START_KEY = "hifz_manzil_cycle_start";

/**
 * The stored long-term cycle start, or `fallback` stored as the start when none is stored yet. Pass a
 * transaction so the setting and its queued upload commit with the caller's other writes.
 */
export async function ensureLongTermCycleStart(db: DatabaseExecutor, fallback: LocalDate): Promise<LocalDate> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM user_settings WHERE key = ? AND deleted_at IS NULL",
    [LONG_TERM_CYCLE_START_KEY],
  );
  if (row?.value) return row.value;
  await putUserSetting(db, LONG_TERM_CYCLE_START_KEY, fallback);
  return fallback;
}

/**
 * The pages the person knows, for the similar verses (MUT-01 to MUT-04): those with a live page card,
 * and in ayah review those whose page card a unit switch set aside (UNIT-02). The switch marks its
 * suspension with the Unix epoch (UNIT_SWITCH_SUSPENDED_AT in lib/hifz/unit-switch, which imports
 * this module); a page the person suspended by hand stays out.
 */
/**
 * The pages of today's review list as first built on this device, or none when today's list has not
 * been built yet. A read only: loadTodayWird builds and stores the list.
 */
export async function readTodayPlanPageNumbers(db: DatabaseExecutor, today: LocalDate): Promise<number[]> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM user_settings WHERE key = ?", [TODAY_PLAN_KEY]);
  const snapshot = parseSnapshot(row?.value);
  if (!snapshot || snapshot.date !== today) return [];
  return snapshot.ids.flatMap((id) => {
    const unit = parsePageUnit(id);
    return unit ? [unit.page] : [];
  });
}

export { readMemorizedPageNumbers } from "./memorized-ayahs";
