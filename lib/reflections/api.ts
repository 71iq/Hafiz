import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import type {
  Reflection,
  ReflectionComment,
  ReflectionCommentSort,
  ReflectionFeedFilter,
  ReflectionFeedSort,
  ReflectionJuzRange,
} from "./types";
import { parseCommentRow, parseCommentRows, parseReflectionRow, parseReflectionRows, parseSavedRow } from "./rows";
import { normalizeFeedSort } from "./types";

const PAGE_SIZE = 5;
const FEED_PAGE_SIZE = 10;
const COMMENT_PAGE_SIZE = 20;
const MAX_SEARCH_LENGTH = 120;
const REFLECTION_SELECT =
  "id, user_id, surah, ayah_start, ayah_end, juz_start, juz_end, content, likes_count, comments_count, status, created_at, updated_at, profiles:profiles!reflections_user_id_fkey(username, display_name, avatar_url)";
const CREATE_REFLECTION_SELECT = "*, profiles:profiles!reflections_user_id_fkey(username, display_name, avatar_url)";
const COMMENT_SELECT =
  "id, reflection_id, user_id, content, likes_count, created_at, profiles:profiles!reflection_comments_user_id_fkey(username, display_name, avatar_url)";
const COMMENT_SELECT_WITHOUT_LIKES =
  "id, reflection_id, user_id, content, created_at, profiles:profiles!reflection_comments_user_id_fkey(username, display_name, avatar_url)";

const inFlightReflectionCounts = new Map<string, Promise<number>>();
const inFlightAyahReflections = new Map<string, Promise<{ data: Reflection[]; hasMore: boolean }>>();

function pageBounds(page: number, pageSize: number) {
  const from = page * pageSize;
  return { from, to: from + pageSize };
}

function pageResult<T>(rows: T[], pageSize: number): { data: T[]; hasMore: boolean } {
  const hasMore = rows.length > pageSize;
  return { data: hasMore ? rows.slice(0, pageSize) : rows, hasMore };
}

type CompatibilityError = { code?: string; message?: string; details?: string; hint?: string } | null;
function hasNamedMissingColumn(error: CompatibilityError, column: string): boolean {
  if (!error) return false;
  const text = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();
  const escapedColumn = column.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const quoted = `["']?${escapedColumn}["']?`;
  const postgrest = new RegExp(`could not find (?:the )?${quoted} column(?: of| in|$)`).test(text);
  const postgres = new RegExp(
    `column\\s+(?:"?[a-z0-9_]+"?\\.){0,2}${quoted}(?:\\s+of\\s+relation\\s+["'a-z0-9_.]+)?\\s+does not exist`,
  ).test(text);
  if (error.code === "PGRST204") return postgrest;
  if (error.code === "42703") return postgres;
  return !error.code && (postgrest || postgres);
}
function isMissingColumnError(error: CompatibilityError, column: string): boolean {
  return hasNamedMissingColumn(error, column);
}
function isMissingCommentLikesTableError(error: CompatibilityError): boolean {
  if (!error) return false;
  const text = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();
  const table = `["']?(?:"?public"?\\.)?"?reflection_comment_likes"?["']?(?=\\s|$)`;
  const postgrest = new RegExp(`could not find (?:the )?table ${table}`).test(text);
  const postgres = new RegExp(`relation\\s+${table}\\s+does not exist`).test(text);
  if (error.code === "PGRST205") return postgrest;
  if (error.code === "42P01") return postgres;
  return !error.code && (postgrest || postgres);
}

function normalizeSearchTerm(value?: string): string {
  return (value ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_SEARCH_LENGTH);
}

function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

async function attachUserLikes(reflections: Reflection[], userId?: string): Promise<Reflection[]> {
  if (!userId || reflections.length === 0) return reflections;

  const { data: likes, error } = await supabase
    .from("reflection_likes")
    .select("reflection_id")
    .eq("user_id", userId)
    .in(
      "reflection_id",
      reflections.map((r) => r.id),
    );

  if (error) throw error;

  const likedSet = new Set((likes ?? []).map((l) => l.reflection_id));
  return reflections.map((reflection) => ({
    ...reflection,
    user_has_liked: likedSet.has(reflection.id),
  }));
}

async function attachUserCommentLikes(comments: ReflectionComment[], userId?: string): Promise<ReflectionComment[]> {
  if (!userId || comments.length === 0) return comments;

  const { data: likes, error } = await supabase
    .from("reflection_comment_likes")
    .select("comment_id")
    .eq("user_id", userId)
    .in(
      "comment_id",
      comments.map((comment) => comment.id),
    );

  if (error) {
    if (isMissingCommentLikesTableError(error)) return comments;
    throw error;
  }

  const likedSet = new Set((likes ?? []).map((like) => like.comment_id));
  return comments.map((comment) => ({
    ...comment,
    user_has_liked: likedSet.has(comment.id),
  }));
}

/** Fetch reflections for a specific ayah (or range that includes it) */
export async function fetchReflections(
  surah: number,
  ayah: number,
  page: number,
  userId?: string,
): Promise<{ data: Reflection[]; hasMore: boolean }> {
  if (!isSupabaseConfigured()) return { data: [], hasMore: false };

  const key = `${surah}:${ayah}:${page}:${userId ?? ""}`;
  const existing = inFlightAyahReflections.get(key);
  if (existing) return existing;

  const run = (async () => {
    const { from, to } = pageBounds(page, PAGE_SIZE);

    const { data, error } = await supabase
      .from("reflections")
      .select(REFLECTION_SELECT)
      .eq("surah", surah)
      .lte("ayah_start", ayah)
      .gte("ayah_end", ayah)
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .range(from, to);

    if (error) throw error;

    const resultPage = pageResult(parseReflectionRows(data), PAGE_SIZE);
    const trimmed = await attachUserLikes(resultPage.data, userId);
    return { data: trimmed, hasMore: resultPage.hasMore };
  })().finally(() => {
    if (inFlightAyahReflections.get(key) === run) inFlightAyahReflections.delete(key);
  });
  inFlightAyahReflections.set(key, run);
  return run;
}

/** Fetch the global reflection feed with optional Quran filters */
export async function fetchReflectionFeed({
  filter,
  sort,
  page,
  userId,
  juzRanges,
  searchTerm,
}: {
  filter: ReflectionFeedFilter;
  sort: ReflectionFeedSort;
  page: number;
  userId?: string;
  juzRanges?: ReflectionJuzRange[];
  searchTerm?: string;
}): Promise<{ data: Reflection[]; hasMore: boolean }> {
  if (!isSupabaseConfigured()) return { data: [], hasMore: false };

  const { from, to } = pageBounds(page, FEED_PAGE_SIZE);
  const normalizedSearch = normalizeSearchTerm(searchTerm);

  let query = supabase
    .from("reflections")
    .select(REFLECTION_SELECT)
    .eq("status", "active");

  if (filter.type === "surah") {
    query = query.eq("surah", filter.surah);
  } else if (filter.type === "juz") {
    const filters = (juzRanges ?? [])
      .filter((range) => range.juz === filter.juz)
      .map((range) => `and(surah.eq.${range.surah},ayah_start.lte.${range.ayah_end},ayah_end.gte.${range.ayah_start})`);
    if (filters.length === 0) return { data: [], hasMore: false };
    query = query.or(filters.join(","));
  }

  if (normalizedSearch) {
    query = query.ilike("content", `%${escapeIlikePattern(normalizedSearch)}%`);
  }

  switch (normalizeFeedSort(sort)) {
    case "popular":
      query = query
        .order("likes_count", { ascending: false })
        .order("comments_count", { ascending: false })
        .order("created_at", { ascending: false });
      break;
    case "newest":
    default:
      query = query
        .order("created_at", { ascending: false })
        .order("likes_count", { ascending: false })
        .order("comments_count", { ascending: false });
      break;
  }

  const { data, error } = await query.range(from, to);
  if (error) throw error;

  const pageResultData = pageResult(parseReflectionRows(data), FEED_PAGE_SIZE);
  const trimmed = await attachUserLikes(pageResultData.data, userId);

  return { data: trimmed, hasMore: pageResultData.hasMore };
}

/** Get reflection count for an ayah */
export async function fetchReflectionCount(surah: number, ayah: number): Promise<number> {
  if (!isSupabaseConfigured()) return 0;

  const key = `${surah}:${ayah}`;
  const existing = inFlightReflectionCounts.get(key);
  if (existing) return existing;

  const run = (async () => {
    const { count, error } = await supabase
      .from("reflections")
      .select("id", { count: "exact", head: true })
      .eq("surah", surah)
      .lte("ayah_start", ayah)
      .gte("ayah_end", ayah)
      .eq("status", "active");

    if (error) throw error;
    return count ?? 0;
  })().finally(() => {
    if (inFlightReflectionCounts.get(key) === run) inFlightReflectionCounts.delete(key);
  });
  inFlightReflectionCounts.set(key, run);
  return run;
}

// Reflections, comments and likes are written only through server functions, which lock in the same
// order as account deletion. Each names the account it writes for, and the server refuses it when
// another account is signed in by then.

/** Create a new reflection. */
export async function createReflection(
  userId: string,
  surah: number,
  ayahStart: number,
  ayahEnd: number,
  juzStart: number,
  juzEnd: number,
  content: string,
  canContinue: () => boolean = () => true,
): Promise<Reflection> {
  if (!canContinue()) throw new Error("Reflection creation superseded");
  const { data, error } = await supabase
    .rpc("create_reflection", {
      p_user_id: userId,
      p_surah: surah,
      p_ayah_start: ayahStart,
      p_ayah_end: ayahEnd,
      p_juz_start: juzStart,
      p_juz_end: juzEnd,
      p_content: content,
    })
    .select(CREATE_REFLECTION_SELECT)
    .single();

  if (error) throw error;
  return parseSavedRow("reflection", parseReflectionRow, data);
}

/** Toggle like on a reflection */
export async function toggleLike(userId: string, reflectionId: string, currentlyLiked: boolean): Promise<boolean> {
  const liked = !currentlyLiked;
  const { error } = await supabase.rpc("set_reflection_like", {
    p_user_id: userId,
    p_reflection_id: reflectionId,
    p_liked: liked,
  });
  if (error) throw error;
  return liked;
}

/** Fetch comments for a reflection */
export async function fetchComments(
  reflectionId: string,
  page: number,
  sort: ReflectionCommentSort = "oldest",
  userId?: string,
): Promise<{ data: ReflectionComment[]; hasMore: boolean }> {
  if (!isSupabaseConfigured()) return { data: [], hasMore: false };

  const { from, to } = pageBounds(page, COMMENT_PAGE_SIZE);
  const buildQuery = (selectColumns: string) =>
    supabase
      .from("reflection_comments")
      .select(selectColumns)
      .eq("reflection_id", reflectionId);

  const applySort = (query: ReturnType<typeof buildQuery>, nextSort: ReflectionCommentSort, usePopularity: boolean) => {
    if (nextSort === "newest") return query.order("created_at", { ascending: false });
    if (nextSort === "popular" && usePopularity) {
      return query.order("likes_count", { ascending: false }).order("created_at", { ascending: false });
    }
    if (nextSort === "popular") return query.order("created_at", { ascending: false });
    return query.order("created_at", { ascending: true });
  };

  const { data, error } = await applySort(buildQuery(COMMENT_SELECT), sort, true).range(from, to);

  if (error && isMissingColumnError(error, "likes_count")) {
    const fallback = await applySort(buildQuery(COMMENT_SELECT_WITHOUT_LIKES), sort, false).range(from, to);
    if (fallback.error) throw fallback.error;
    const result = pageResult(parseCommentRows(fallback.data), COMMENT_PAGE_SIZE);
    return { ...result, data: await attachUserCommentLikes(result.data, userId) };
  }

  if (error) throw error;
  const result = pageResult(parseCommentRows(data), COMMENT_PAGE_SIZE);
  return { ...result, data: await attachUserCommentLikes(result.data, userId) };
}

/** Add a comment to a reflection. */
export async function addComment(userId: string, reflectionId: string, content: string): Promise<ReflectionComment> {
  const { data, error } = await supabase
    .rpc("add_reflection_comment", { p_user_id: userId, p_reflection_id: reflectionId, p_content: content })
    .select(COMMENT_SELECT)
    .single();

  if (error) throw error;
  return { ...parseSavedRow("comment", parseCommentRow, data), user_has_liked: false };
}

/** Toggle like on a comment */
export async function toggleCommentLike(userId: string, commentId: string, currentlyLiked: boolean): Promise<boolean> {
  const liked = !currentlyLiked;
  const { error } = await supabase.rpc("set_reflection_comment_like", {
    p_user_id: userId,
    p_comment_id: commentId,
    p_liked: liked,
  });
  if (error) throw error;
  return liked;
}

/** Report a reflection */
export async function reportReflection(reporterId: string, reflectionId: string, reason?: string): Promise<void> {
  const { error } = await supabase
    .from("reports")
    .insert({ reporter_id: reporterId, reflection_id: reflectionId, reason });

  if (error) throw error;
}

/**
 * Deletes the signed-in author's own reflection with its comments and likes (physical delete on the
 * server, which checks the expected account). Resolves true when the server deleted it and false when
 * it no longer exists or is not this account's. Errors are thrown, never reported as a deletion.
 */
export async function deleteReflection(userId: string, reflectionId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("delete_reflection", {
    p_user_id: userId,
    p_reflection_id: reflectionId,
  });
  if (error) throw error;
  return data === true;
}

/** Deletes the signed-in author's own comment with its likes. True, false and errors as above. */
export async function deleteReflectionComment(userId: string, commentId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("delete_reflection_comment", {
    p_user_id: userId,
    p_comment_id: commentId,
  });
  if (error) throw error;
  return data === true;
}
