/**
 * Engagement spec v4, 3.9: line selection, shared by every surface that picks a line from a pool.
 * Pure. A caller passes the eligible lines (predicates, the pool and any premise arc already
 * applied), the lines this surface showed before, and, for notifications, the local success counts.
 *
 * 1. Lines shown on this surface in the last 10 days are left out.
 * 2. If that leaves none: lines shown fewer than 3 times in the last 30 days, other than the pool's
 *    last one shown. If that leaves none: any line other than that one. Only a pool of one line
 *    repeats it.
 * 3. Each remaining line gets a weight: a capped success weight (lines that led to a session within
 *    2 hours rank a little higher), times a recency penalty with a 15-day half-life, times a novelty
 *    bonus for a line never shown, floored at a tenth of the best weight so every line keeps a chance.
 * 4. The pick is drawn by weight with the caller's PRNG, seeded per surface, date and slot, so a
 *    replan on the same day draws the same line.
 */

/** 3.9: a line shown on a surface is not shown there again within 10 days. */
export const NO_REPEAT_DAYS = 10;
/** 8.0 month-2 variety: no line more than 3 times in 30 days on one surface. */
export const VARIETY_WINDOW_DAYS = 30;
export const VARIETY_MAX_USES = 3;
/** 3.9, 3.16: success counts cover the last 90 days of the notification log. */
export const SUCCESS_WINDOW_DAYS = 90;

/** Beta(1, 6) prior: a line with no sends rates 1/7, the same as an empty family. */
const PRIOR_STARTS = 1;
const PRIOR_FAILS = 6;
export const SUCCESS_WEIGHT_MIN = 0.8;
export const SUCCESS_WEIGHT_MAX = 1.25;
const RECENCY_HALF_LIFE_DAYS = 15;
const RECENCY_PENALTY = 0.9;
export const NOVELTY_BONUS = 1.3;
export const EXPLORATION_FLOOR = 0.1;

const DAY_MS = 86_400_000;

/** A line shown on this surface: its key and the instant it was shown, in ms. */
export type LineUse = Readonly<{ key: string; at: number }>;

/** Sends of a line in this language, and how many were followed by a session start within 2 hours. */
export type LineStats = Readonly<{ sends: number; starts: number }>;

function rate(stats: LineStats | undefined): number {
  const sends = stats?.sends ?? 0;
  const starts = Math.min(stats?.starts ?? 0, sends);
  return (starts + PRIOR_STARTS) / (sends + PRIOR_STARTS + PRIOR_FAILS);
}

/** w_t: the line's rate over its family's pooled rate, kept within 0.8 to 1.25. */
export function successWeight(line: LineStats | undefined, family: LineStats | undefined): number {
  const ratio = rate(line) / rate(family);
  return Math.min(SUCCESS_WEIGHT_MAX, Math.max(SUCCESS_WEIGHT_MIN, ratio));
}

/** r_t: 1 for a line shown at this instant, halving every 15 days; 0 for a line never shown. */
export function recency(daysSince: number): number {
  return Number.isFinite(daysSince) ? 0.5 ** (Math.max(0, daysSince) / RECENCY_HALF_LIFE_DAYS) : 0;
}

/** The pooled counts of a set of lines, for p_k. */
export function pooledStats(keys: Iterable<string>, stats: ReadonlyMap<string, LineStats>): LineStats {
  let sends = 0;
  let starts = 0;
  for (const key of keys) {
    const line = stats.get(key);
    if (!line) continue;
    sends += line.sends;
    starts += Math.min(line.starts, line.sends);
  }
  return { sends, starts };
}

type UseSummary = Readonly<{ last: number; recent: number }>;

/**
 * Each line's last showing and its showings in the last 30 days. One showing can reach a caller
 * twice (a delivered reminder and its stored pick), so a key at one instant counts once.
 */
function summarize(history: readonly LineUse[], at: number): Map<string, UseSummary> {
  const uses = new Map<string, UseSummary>();
  const seen = new Set<string>();
  const windowStart = at - VARIETY_WINDOW_DAYS * DAY_MS;
  for (const use of history) {
    if (!(use.at <= at)) continue;
    const id = `${use.key}@${use.at}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const known = uses.get(use.key);
    uses.set(use.key, {
      last: Math.max(known?.last ?? -Infinity, use.at),
      recent: (known?.recent ?? 0) + (use.at > windowStart ? 1 : 0),
    });
  }
  return uses;
}

/**
 * Of the given keys, the one shown last before `at`, or null. A surface history mixes families (a
 * morning and an evening reminder, a calm and a done widget line), so "the last one shown" is the
 * pool's own last line, not the surface's latest entry.
 */
function lastShown(history: readonly LineUse[], at: number, keys: ReadonlySet<string>): string | null {
  let latest: LineUse | null = null;
  for (const use of history) {
    if (!keys.has(use.key) || !(use.at <= at)) continue;
    if (latest === null || use.at >= latest.at) latest = use;
  }
  return latest?.key ?? null;
}

/** Steps 1 and 2: the lines the rules allow at `at`, in the order given. */
export function allowedLines<T>(
  candidates: readonly T[],
  keyOf: (line: T) => string,
  history: readonly LineUse[],
  at: number,
): T[] {
  const uses = summarize(history, at);
  const fresh = candidates.filter((line) => {
    const last = uses.get(keyOf(line))?.last;
    return last === undefined || at - last >= NO_REPEAT_DAYS * DAY_MS;
  });
  if (fresh.length > 0) return fresh;
  const latest = lastShown(history, at, new Set(candidates.map(keyOf)));
  const notLast = candidates.filter((line) => keyOf(line) !== latest);
  const varied = notLast.filter((line) => (uses.get(keyOf(line))?.recent ?? 0) < VARIETY_MAX_USES);
  if (varied.length > 0) return varied;
  return notLast.length > 0 ? notLast : [...candidates];
}

/** Step 3: weight_t for each allowed line, with the exploration floor applied. */
export function lineWeights(
  keys: readonly string[],
  options: Readonly<{
    at: number;
    history: readonly LineUse[];
    stats?: ReadonlyMap<string, LineStats>;
    family?: LineStats;
  }>,
): number[] {
  const uses = summarize(options.history, options.at);
  const raw = keys.map((key) => {
    const use = uses.get(key);
    const days = use ? (options.at - use.last) / DAY_MS : Infinity;
    const w = successWeight(options.stats?.get(key), options.family);
    const novelty = use ? 1 : NOVELTY_BONUS;
    return w * (1 - RECENCY_PENALTY * recency(days)) * novelty;
  });
  const best = Math.max(0, ...raw);
  return raw.map((weight) => Math.max(weight, EXPLORATION_FLOOR * best));
}

/**
 * One line by 3.9, or null for an empty pool. `random` gives a number in [0, 1); pass seededRandom
 * of the surface, date and slot so replans draw the same line.
 */
export function selectLine<T>(
  input: Readonly<{
    candidates: readonly T[];
    keyOf: (line: T) => string;
    at: Date;
    history: readonly LineUse[];
    random: () => number;
    stats?: ReadonlyMap<string, LineStats>;
    family?: LineStats;
  }>,
): T | null {
  const at = input.at.getTime();
  const allowed = allowedLines(input.candidates, input.keyOf, input.history, at);
  if (allowed.length === 0) return null;
  if (allowed.length === 1) return allowed[0];
  const weights = lineWeights(allowed.map(input.keyOf), {
    at,
    history: input.history,
    stats: input.stats,
    family: input.family,
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!(total > 0)) return allowed[0];
  let roll = Math.min(Math.max(input.random(), 0), 1 - Number.EPSILON) * total;
  for (let index = 0; index < allowed.length; index += 1) {
    roll -= weights[index];
    if (roll < 0) return allowed[index];
  }
  return allowed[allowed.length - 1];
}

/** FNV-1a with a final mix, as a 32-bit seed. */
export function hashSeed(seed: string): number {
  let hash = 0x811c9dc5;
  for (const character of seed) hash = Math.imul(hash ^ character.charCodeAt(0), 0x01000193);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

/** A small PRNG (mulberry32) seeded by a string: the same seed gives the same sequence. */
export function seededRandom(seed: string): () => number {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** 3.9: the seed of a pick, hash(install salt, local date, slot type), with the surface beside it. */
export function lineSeed(parts: Readonly<{ salt: string; surface: string; date: string; slot: string }>): string {
  return `${parts.salt}|${parts.surface}|${parts.date}|${parts.slot}`;
}

/** A local date as an instant (noon UTC), so gaps between dated picks are whole days. */
export function dayInstant(date: string): number {
  return Date.parse(`${date}T12:00:00.000Z`);
}

/** A line a surface showed on a local date (Home, session end and widget picks). */
export type DatedUse = Readonly<{ key: string; date: string }>;

/**
 * The history of a surface whose picks are kept per date: the dated picks before `today`. A caller
 * that knows only the keys shown in the last 10 days passes them as `recent`; they count as shown
 * yesterday, which keeps the 10-day rule.
 */
export function datedHistory(
  today: string,
  shown: readonly DatedUse[] | undefined,
  recent: readonly string[] = [],
): LineUse[] {
  if (shown) return shown.filter((use) => use.date < today).map((use) => ({ key: use.key, at: dayInstant(use.date) }));
  const yesterday = dayInstant(today) - DAY_MS;
  return recent.map((key) => ({ key, at: yesterday }));
}

/** 3.9 for a surface picked per date and slot: selectLine at the date, seeded by the date and slot. */
export function selectDatedLine<T>(
  input: Readonly<{
    candidates: readonly T[];
    keyOf: (line: T) => string;
    date: string;
    seed: string;
    history: readonly LineUse[];
  }>,
): T | null {
  return selectLine({
    candidates: input.candidates,
    keyOf: input.keyOf,
    at: new Date(dayInstant(input.date)),
    history: input.history,
    random: seededRandom(input.seed),
  });
}
