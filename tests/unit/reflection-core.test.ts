import { hashKey, QueryClient } from "@tanstack/react-query";
import {
  completeReflectionJourneyLevel,
  getReflectionJourneySummary,
  listReflectionJourneyLevels,
  saveReflectionJourneyDraft,
} from "@/lib/reflection-journey/queries";
import {
  checkJourneyCompletion,
  isJourneyComplete,
  journeyNextLevelId,
  selectDefaultJourneyLevel,
} from "@/lib/reflection-journey/selection";
import type { ReflectionJourneyLevelStatus } from "@/lib/reflection-journey/types";
import {
  addComment,
  createReflection,
  deleteReflection,
  deleteReflectionComment,
  fetchComments,
  fetchReflectionFeed,
  fetchReflections,
  toggleCommentLike,
  toggleLike,
} from "@/lib/reflections/api";
import { reflectionQueryKeys as keys } from "@/lib/reflections/query-keys";
import { SavedRowUnreadableError } from "@/lib/reflections/rows";
import type { ReflectionFeedFilter, ReflectionJuzRange } from "@/lib/reflections/types";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const mockFrom = jest.fn();
const mockRpc = jest.fn();
jest.mock("@/lib/supabase", () => ({
  supabase: { from: (...args: unknown[]) => mockFrom(...args), rpc: (...args: unknown[]) => mockRpc(...args) },
  isSupabaseConfigured: () => true,
}));

type Result = { data?: unknown; error?: unknown; count?: number };
type Builder = {
  calls: Array<[string, ...unknown[]]>;
  result: Result | Promise<Result>;
  select(...args: unknown[]): Builder;
  eq(...args: unknown[]): Builder;
  lte(...args: unknown[]): Builder;
  gte(...args: unknown[]): Builder;
  in(...args: unknown[]): Builder;
  or(...args: unknown[]): Builder;
  ilike(...args: unknown[]): Builder;
  order(...args: unknown[]): Builder;
  range(...args: unknown[]): Builder;
  insert(...args: unknown[]): Builder;
  delete(...args: unknown[]): Builder;
  single(): Promise<Result>;
  then(resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown): Promise<unknown>;
};

const builders: Builder[] = [];
let results: (Result | Promise<Result>)[] = [];

function makeBuilder(table: string): Builder {
  const calls: Builder["calls"] = [];
  const builder = {} as Builder;
  const record = (method: string, ...args: unknown[]): Builder => {
    calls.push([method, ...args]);
    if (method === "insert") calls.push(["table", table]);
    return builder;
  };
  Object.assign(builder, {
    calls,
    result: results.shift() ?? { data: [] },
    select: (...args: unknown[]) => record("select", ...args),
    eq: (...args: unknown[]) => record("eq", ...args),
    lte: (...args: unknown[]) => record("lte", ...args),
    gte: (...args: unknown[]) => record("gte", ...args),
    in: (...args: unknown[]) => record("in", ...args),
    or: (...args: unknown[]) => record("or", ...args),
    ilike: (...args: unknown[]) => record("ilike", ...args),
    order: (...args: unknown[]) => record("order", ...args),
    range: (...args: unknown[]) => record("range", ...args),
    insert: (...args: unknown[]) => record("insert", ...args),
    delete: (...args: unknown[]) => record("delete", ...args),
    single: () => Promise.resolve(builder.result),
    then: (resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(builder.result).then(resolve, reject),
  });
  builders.push(builder);
  return builder;
}

const reflectionRow = (id = "r1", overrides: Record<string, unknown> = {}) => ({
  id,
  user_id: "author",
  surah: 2,
  ayah_start: 1,
  ayah_end: 1,
  juz_start: null,
  juz_end: null,
  content: `safe ${id}`,
  likes_count: 0,
  comments_count: 0,
  status: "active" as const,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...overrides,
});
const commentRow = (id = "c1", overrides: Record<string, unknown> = {}) => ({
  id,
  reflection_id: "post",
  user_id: "author",
  content: `safe ${id}`,
  likes_count: 0,
  created_at: "2026-01-01T00:00:00Z",
  ...overrides,
});

describe("reflection API pages, RPC writes, deletions, and row validation (RF-192)", () => {
  beforeEach(() => {
    builders.length = 0;
    results = [];
    mockFrom.mockReset().mockImplementation((table: string) => makeBuilder(table));
    mockRpc.mockReset().mockImplementation(() => makeBuilder("rpc"));
  });

  it("propagates viewer-like errors, enforces strict compatibility fallbacks, and handles unsupported sort", async () => {
    const permError = { code: "42501", message: "permission denied" };
    results = [{ data: [reflectionRow("r1")] }, { data: null, error: permError }];
    await expect(fetchReflections(2, 1, 0, "viewer")).rejects.toBe(permError);

    for (const error of [
      { code: "PGRST204", message: "unrelated cached schema error" },
      { code: "PGRST205", message: "relation reflection_comments missing" },
      { code: "42501", message: "likes_count is not available to this role" },
      { code: "42703", message: "column unrelated does not exist", hint: "query also uses likes_count" },
    ]) {
      builders.length = 0;
      results = [{ data: null, error }];
      await expect(fetchComments("post", 0, "popular", "viewer")).rejects.toBe(error);
      expect(builders).toHaveLength(1);
    }

    builders.length = 0;
    const missing = { code: "42703", message: "column likes_count does not exist" };
    const fallbackError = { code: "08006", message: "connection lost" };
    results = [{ data: null, error: missing }, { data: null, error: fallbackError }];
    await expect(fetchComments("post", 0, "popular")).rejects.toBe(fallbackError);
    expect(builders).toHaveLength(2);
    expect(builders[1].calls).toContainEqual(["order", "created_at", { ascending: false }]);
    expect(builders[1].calls).not.toContainEqual(["order", "likes_count", { ascending: false }]);

    builders.length = 0;
    results = [
      { data: null, error: { code: "42703", message: 'column "likes_count" of relation "reflection_comments" does not exist' } },
      { data: [commentRow("c1")] },
    ];
    await expect(fetchComments("post", 0, "popular")).resolves.toMatchObject({ data: [{ id: "c1" }] });
    expect(builders).toHaveLength(2);

    for (const [error, tolerated] of [
      [{ code: "PGRST205", message: "Could not find the table 'public.reflection_comment_likes' in the schema cache" }, true],
      [{ code: "42P01", message: "relation public.reflection_comment_likes does not exist" }, true],
      [{ code: "PGRST205", message: "Could not find the table 'public.other' in the schema cache" }, false],
      [{ code: "42501", message: "permission denied for table reflection_comment_likes" }, false],
      [{ code: "08006", message: "network unavailable for reflection_comment_likes" }, false],
      [{ code: "PGRST202", message: "reflection_comment_likes missing from schema cache" }, false],
      [{ code: "42P01", message: "relation unrelated does not exist", hint: "query uses reflection_comment_likes" }, false],
    ] as const) {
      results = [{ data: [commentRow("c1")] }, { data: null, error }];
      const req = fetchComments("post", 0, "oldest", "viewer");
      if (tolerated) await expect(req).resolves.toMatchObject({ data: [{ id: "c1", likes_count: 0 }] });
      else await expect(req).rejects.toBe(error);
    }

    for (const code of ["PGRST205", "42P01", "42501"]) {
      const error = {
        code,
        message:
          code === "42P01"
            ? 'relation "public.reflection_comment_likes_history" does not exist'
            : "Could not find the table 'public.reflection_comment_likes_history' in the schema cache",
      };
      results = [{ data: [commentRow("c1")] }, { data: null, error }];
      await expect(fetchComments("post", 0, "oldest", "viewer")).rejects.toBe(error);
    }

    builders.length = 0;
    results = [{ data: [] }];
    await fetchReflectionFeed({ filter: { type: "all" }, sort: "oldest" as never, page: 0 });
    expect(builders[0].calls.filter(([m]) => m === "order")[0]).toEqual(["order", "created_at", { ascending: false }]);
  });

  it("uses adjacent lookahead windows across page sizes 5/10/20 and enriches viewer likes selectively", async () => {
    for (const size of [5, 10, 20] as const) {
      builders.length = 0;
      if (size === 20) {
        results = [
          { data: Array.from({ length: size + 1 }, (_, i) => commentRow(`c${i}`)) },
          { data: Array.from({ length: size + 1 }, (_, i) => commentRow(`c${size + i}`)) },
        ];
        const first = await fetchComments("post", 0, "oldest");
        const second = await fetchComments("post", 1, "oldest");
        expect(builders[0].calls).toContainEqual(["range", 0, size]);
        expect(builders[1].calls).toContainEqual(["range", size, size * 2]);
        expect(first).toMatchObject({ hasMore: true, data: Array.from({ length: size }, (_, i) => ({ id: `c${i}` })) });
        expect(second).toMatchObject({ hasMore: true, data: Array.from({ length: size }, (_, i) => ({ id: `c${size + i}` })) });
        expect(first.data.some((row) => row.id === second.data[0].id)).toBe(false);
      } else {
        const firstRows = Array.from({ length: size + 1 }, (_, i) => reflectionRow(`r${i}`));
        const secondRows = Array.from({ length: size + 1 }, (_, i) => reflectionRow(`r${size + i}`));
        results = [{ data: firstRows }, { data: [{ reflection_id: "r0" }] }, { data: secondRows }, { data: [{ reflection_id: `r${size}` }] }];
        const fetchPage = (page: number) =>
          size === 5
            ? fetchReflections(2, 1, page, "viewer")
            : fetchReflectionFeed({ filter: { type: "all" }, sort: "newest", page, userId: "viewer" });
        const first = await fetchPage(0);
        const second = await fetchPage(1);
        expect(builders[0].calls).toContainEqual(["range", 0, size]);
        expect(builders[2].calls).toContainEqual(["range", size, size * 2]);
        expect(first.data).toHaveLength(size);
        expect(first.hasMore).toBe(true);
        expect(first.data.some((row) => row.id === firstRows[size].id)).toBe(false);
        expect(second.data).toHaveLength(size);
        expect(second.hasMore).toBe(true);
        expect(second.data[0].id).toBe(`r${size}`);
        expect(second.data.some((row) => row.id === secondRows[size].id)).toBe(false);
      }
    }

    builders.length = 0;
    results = [{ data: [reflectionRow("r1"), reflectionRow("r2")] }, { data: [{ reflection_id: "r2" }] }];
    await expect(fetchReflections(2, 1, 0, "viewer")).resolves.toMatchObject({
      data: [
        { id: "r1", user_has_liked: false },
        { id: "r2", user_has_liked: true },
      ],
    });
    expect(builders[1].calls).toContainEqual(["eq", "user_id", "viewer"]);

    builders.length = 0;
    results = [{ data: [reflectionRow("r1")] }];
    await fetchReflections(2, 1, 0);
    expect(builders).toHaveLength(1);

    builders.length = 0;
    results = [{ data: [] }];
    await fetchReflections(2, 1, 0, "viewer");
    expect(builders).toHaveLength(1);
  });

  it("routes writes, likes, retired-caller guards, and physical deletions through RPCs", async () => {
    results = [{ data: reflectionRow("new") }];
    await expect(createReflection("viewer", 2, 1, 2, 1, 1, "safe content")).resolves.toMatchObject({ id: "new" });
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith("create_reflection", {
      p_user_id: "viewer",
      p_surah: 2,
      p_ayah_start: 1,
      p_ayah_end: 2,
      p_juz_start: 1,
      p_juz_end: 1,
      p_content: "safe content",
    });
    expect(builders[0].calls[0]).toEqual([
      "select",
      "*, profiles:profiles!reflections_user_id_fkey(username, display_name, avatar_url)",
    ]);

    results = [{ data: commentRow("new") }];
    await expect(addComment("viewer", "post", "safe comment")).resolves.toMatchObject({ id: "new", user_has_liked: false });
    expect(mockRpc).toHaveBeenCalledWith("add_reflection_comment", {
      p_user_id: "viewer",
      p_reflection_id: "post",
      p_content: "safe comment",
    });

    const refused = { code: "P0001", message: "reflection_not_found" };
    results = [{ data: null, error: refused }, { data: null, error: refused }, { data: null, error: refused }];
    await expect(addComment("viewer", "post", "safe comment")).rejects.toBe(refused);
    await expect(createReflection("viewer", 2, 1, 2, 1, 1, "safe content")).rejects.toBe(refused);
    await expect(toggleLike("viewer", "post", false)).rejects.toBe(refused);

    mockRpc.mockClear();
    results = [{ data: true }, { data: false }];
    await expect(toggleLike("viewer", "post", false)).resolves.toBe(true);
    await expect(toggleCommentLike("viewer", "comment", true)).resolves.toBe(false);
    expect(mockRpc).toHaveBeenNthCalledWith(1, "set_reflection_like", { p_user_id: "viewer", p_reflection_id: "post", p_liked: true });
    expect(mockRpc).toHaveBeenNthCalledWith(2, "set_reflection_comment_like", {
      p_user_id: "viewer",
      p_comment_id: "comment",
      p_liked: false,
    });
    expect(mockFrom).not.toHaveBeenCalled();

    mockRpc.mockClear();
    builders.length = 0;
    await expect(createReflection("viewer", 2, 1, 2, 1, 1, "safe content", () => false)).rejects.toThrow("superseded");
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(builders).toHaveLength(0);

    results = [{ data: true }, { data: true }];
    await expect(deleteReflection("viewer", "post")).resolves.toBe(true);
    await expect(deleteReflectionComment("viewer", "comment")).resolves.toBe(true);
    expect(mockRpc).toHaveBeenNthCalledWith(1, "delete_reflection", { p_user_id: "viewer", p_reflection_id: "post" });
    expect(mockRpc).toHaveBeenNthCalledWith(2, "delete_reflection_comment", { p_user_id: "viewer", p_comment_id: "comment" });
    expect(mockFrom).not.toHaveBeenCalled();

    results = [{ data: false }, { data: false }, { data: null }];
    await expect(deleteReflection("viewer", "post")).resolves.toBe(false);
    await expect(deleteReflectionComment("viewer", "comment")).resolves.toBe(false);
    await expect(deleteReflection("viewer", "post")).resolves.toBe(false);

    const authErr = { code: "42501", message: "account_changed" };
    results = [{ data: null, error: authErr }, { data: true, error: authErr }];
    await expect(deleteReflection("viewer", "post")).rejects.toBe(authErr);
    await expect(deleteReflectionComment("viewer", "comment")).rejects.toBe(authErr);
  });

  it("validates server reflection/comment rows, preserves null fallbacks, and reports unreadable saved rows", async () => {
    const validRef = (overrides: Record<string, unknown> = {}) =>
      reflectionRow("r1", {
        ayah_start: 255,
        ayah_end: 255,
        juz_start: 3,
        juz_end: 3,
        content: "A sanitized reflection",
        likes_count: 4,
        comments_count: 1,
        profiles: { username: "author", display_name: null, avatar_url: null },
        ...overrides,
      });
    const validComment = (overrides: Record<string, unknown> = {}) =>
      commentRow("c1", {
        reflection_id: "r1",
        content: "A sanitized comment",
        likes_count: 2,
        profiles: { username: "author", display_name: "Author", avatar_url: null },
        ...overrides,
      });
    const feed = () => fetchReflectionFeed({ filter: { type: "all" }, sort: "newest", page: 0 });

    results = [{ data: [validRef(), validRef({ id: "r2", likes_count: null, comments_count: null, juz_start: null, profiles: null })] }];
    const page = await feed();
    expect(page.data[0]).toMatchObject({ id: "r1", likes_count: 4, profiles: { username: "author" } });
    expect(page.data[1]).toMatchObject({ id: "r2", likes_count: 0, comments_count: 0, juz_start: null });
    expect(page.data[1].profiles).toBeUndefined();

    for (const overrides of [
      { likes_count: "4" },
      { content: undefined },
      { status: "archived" },
      { profiles: { username: null, display_name: null, avatar_url: null } },
    ]) {
      results = [{ data: [validRef(), validRef({ id: "r2", ...overrides })] }];
      await expect(feed()).rejects.toThrow();
    }

    results = [{ data: validRef({ ayah_start: "255" }) }];
    await expect(createReflection("author", 2, 255, 255, 3, 3, "A sanitized reflection")).rejects.toBeInstanceOf(
      SavedRowUnreadableError,
    );

    results = [{ data: [validComment(), validComment({ id: "c2", likes_count: null })] }];
    await expect(fetchComments("r1", 0)).resolves.toMatchObject({
      data: [
        { id: "c1", likes_count: 2 },
        { id: "c2", likes_count: 0 },
      ],
    });
    results = [{ data: [validComment({ content: 7 })] }];
    await expect(fetchComments("r1", 0)).rejects.toThrow();
    results = [{ data: validComment({ id: null }) }];
    await expect(addComment("author", "r1", "A sanitized comment")).rejects.toBeInstanceOf(SavedRowUnreadableError);
  });
});

describe("reflection query keys cache contracts", () => {
  const filter: ReflectionFeedFilter = { type: "juz", juz: 3 };
  const ranges: ReflectionJuzRange[] = [{ juz: 3, surah: 2, ayah_start: 253, ayah_end: 286 }];
  const feedKey = (viewerId?: string) =>
    keys.feed.list({ filter, sort: "popular", viewerId, juzRanges: ranges, searchTerm: "نص_%" });
  const viewers: (string | undefined)[] = [undefined, "synthetic-a", "synthetic-b", "", "عربي/[]"];
  let client: QueryClient;

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  });
  afterEach(() => client.clear());

  it("preserves literal shapes, hashes, viewer isolation, non-normalization, and exact prefixes", () => {
    for (const viewerId of viewers) {
      const fExpected = ["reflectionFeed", filter, "popular", viewerId, ranges, "نص_%"];
      expect(feedKey(viewerId)).toEqual(fExpected);
      expect(hashKey(feedKey(viewerId))).toBe(hashKey(fExpected));
      expect(feedKey(viewerId)[1]).toBe(filter);
      expect(feedKey(viewerId)[4]).toBe(ranges);

      const rExpected = ["reflections", 2, 255, 0, viewerId];
      const rActual = keys.reflections.firstPage({ surah: 2, ayah: 255, viewerId });
      expect(rActual).toEqual(rExpected);
      expect(hashKey(rActual)).toBe(hashKey(rExpected));

      const cExpected = ["reflectionComments", "synthetic-post", "newest", viewerId];
      const cActual = keys.comments.list({ reflectionId: "synthetic-post", sort: "newest", viewerId });
      expect(cActual).toEqual(cExpected);
      expect(hashKey(cActual)).toBe(hashKey(cExpected));
    }
    for (const [surah, ayah] of [
      [2, 255],
      [114, 6],
      [0, -1],
    ]) {
      expect(keys.reflections.ayah({ surah, ayah })).toEqual(["reflections", surah, ayah]);
      expect(keys.countAyah({ surah, ayah })).toEqual(["reflectionCount", surah, ayah]);
      expect(keys.count({ surah, ayah, viewerId: "synthetic-a" })).toEqual(["reflectionCount", surah, ayah, "synthetic-a"]);
      expect(keys.count({ surah, ayah })).toEqual(["reflectionCount", surah, ayah, "signed-out"]);
    }
    expect(keys.feed.all).toEqual(["reflectionFeed"]);
    expect(keys.reflections.all).toEqual(["reflections"]);
    expect(keys.comments.all).toEqual(["reflectionComments"]);
    expect(keys.comments.forReflection("post")).toEqual(["reflectionComments", "post"]);
    expect(keys.comments.list({ reflectionId: null, sort: "oldest" })).toEqual(["reflectionComments", null, "oldest", undefined]);

    const f: ReflectionFeedFilter = { type: "all" };
    const before = JSON.stringify({ filter, ranges });
    expect(keys.feed.list({ filter: f, sort: "newest", searchTerm: "" })).toEqual(["reflectionFeed", f, "newest", undefined, undefined, ""]);
    feedKey("synthetic-a");
    expect(JSON.stringify({ filter, ranges })).toBe(before);

    const base: Parameters<typeof keys.feed.list>[0] = { filter, sort: "popular", viewerId: "a", juzRanges: ranges, searchTerm: "term" };
    const variants: Parameters<typeof keys.feed.list>[0][] = [
      base,
      { ...base, viewerId: "b" },
      { ...base, sort: "newest" },
      { ...base, filter: { type: "surah", surah: 2 } },
      { ...base, juzRanges: [] },
      { ...base, searchTerm: "other" },
    ];
    variants.forEach((v, i) => client.setQueryData(keys.feed.list(v), i));
    variants.forEach((v, i) => expect(client.getQueryData(keys.feed.list(v))).toBe(i));
    expect(client.getQueryCache().getAll()).toHaveLength(variants.length);
  });

  it("scopes family/ayah/comment invalidations accurately and keeps infinite-query pages isolated per viewer", async () => {
    const checkInvalidation = async (
      queryKey: readonly unknown[],
      hit: readonly (readonly unknown[])[],
      miss: readonly (readonly unknown[])[],
    ) => {
      client.clear();
      [...hit, ...miss].forEach((k) => client.setQueryData(k, 1));
      await client.invalidateQueries({ queryKey, refetchType: "none" });
      hit.forEach((k) => expect(client.getQueryState(k)?.isInvalidated).toBe(true));
      miss.forEach((k) => expect(client.getQueryState(k)?.isInvalidated).toBe(false));
    };

    await checkInvalidation(
      keys.feed.all,
      [feedKey("a"), feedKey("b"), keys.feed.list({ filter: { type: "all" }, sort: "popular", searchTerm: "" })],
      [["publicProfile", "a"], keys.comments.list({ reflectionId: "p", sort: "oldest", viewerId: "a" }), keys.count({ surah: 2, ayah: 1 })],
    );
    await checkInvalidation(
      keys.reflections.ayah({ surah: 2, ayah: 1 }),
      [keys.reflections.firstPage({ surah: 2, ayah: 1, viewerId: "a" }), keys.reflections.firstPage({ surah: 2, ayah: 1, viewerId: "b" })],
      [keys.reflections.firstPage({ surah: 2, ayah: 2, viewerId: "a" }), keys.count({ surah: 2, ayah: 1 })],
    );
    await checkInvalidation(
      keys.comments.all,
      [keys.comments.list({ reflectionId: "p", sort: "oldest", viewerId: "a" }), keys.comments.list({ reflectionId: "q", sort: "popular", viewerId: "b" })],
      [keys.reflections.firstPage({ surah: 2, ayah: 1, viewerId: "a" })],
    );
    await checkInvalidation(
      keys.comments.forReflection("post"),
      [keys.comments.list({ reflectionId: "post", sort: "oldest", viewerId: "a" }), keys.comments.list({ reflectionId: "post", sort: "popular", viewerId: "b" })],
      [keys.comments.list({ reflectionId: "other", sort: "newest", viewerId: "a" }), keys.count({ surah: 2, ayah: 1 })],
    );

    client.clear();
    for (const viewerId of ["a", "b"]) {
      const result = await client.fetchInfiniteQuery({
        queryKey: feedKey(viewerId),
        initialPageParam: 0,
        pages: 2,
        queryFn: async ({ pageParam }) => ({ page: pageParam, viewerId }),
        getNextPageParam: (last) => last.page + 1,
      });
      expect(result.pageParams).toEqual([0, 1]);
      expect(result.pages).toEqual([
        { page: 0, viewerId },
        { page: 1, viewerId },
      ]);
    }
    expect(client.getQueryCache().getAll()).toHaveLength(2);
  });
});

describe("Reflection Journey selection and SQLite queries", () => {
  let store: OutboxDatabase;
  const statuses = (...values: ReflectionJourneyLevelStatus[]) => values.map((status, i) => ({ id: `level-${i + 1}`, status }));
  const insertLevel = (id: string, order: number) =>
    store.sql
      .prepare(
        `INSERT INTO reflection_journey_levels
          (id, slug, order_index, title_en, title_ar, response_prompt_en, response_prompt_ar, content_json)
         VALUES (?, ?, ?, ?, ?, 'Prompt', 'السؤال', '[]')`,
      )
      .run(id, id, order, `Level ${order}`, `المستوى ${order}`);
  const entryRow = (levelId: string) =>
    store.sql
      .prepare("SELECT status, response_text, completed_at FROM reflection_journey_entries WHERE level_id = ?")
      .get(levelId) as { status: string; response_text: string; completed_at: string | null } | undefined;

  it("selects defaults, computes Next/complete flags, and checks completion bounds", () => {
    expect(selectDefaultJourneyLevel(statuses("completed", "available", "draft"))?.id).toBe("level-3");
    expect(selectDefaultJourneyLevel(statuses("completed", "available", "available"))?.id).toBe("level-2");
    expect(selectDefaultJourneyLevel(statuses("available", "completed", "available"))?.id).toBe("level-1");
    expect(selectDefaultJourneyLevel(statuses("completed", "completed", "completed"))?.id).toBe("level-3");
    expect(selectDefaultJourneyLevel([])).toBeNull();

    expect(journeyNextLevelId(statuses("completed", "available", "available"))).toBe("level-2");
    expect(journeyNextLevelId(statuses("completed", "available", "draft"))).toBeNull();
    expect(journeyNextLevelId(statuses("completed", "completed"))).toBeNull();
    expect(journeyNextLevelId([])).toBeNull();
    expect(isJourneyComplete(statuses("completed", "completed"))).toBe(true);
    expect(isJourneyComplete(statuses("completed", "available"))).toBe(false);
    expect(isJourneyComplete([])).toBe(false);

    expect(checkJourneyCompletion("  123456789  ")).toEqual({ ok: false, reason: "short", length: 9, remaining: 1 });
    expect(checkJourneyCompletion(" 1234567890 ")).toEqual({ ok: true, length: 10 });
    expect(checkJourneyCompletion("x".repeat(5000))).toEqual({ ok: true, length: 5000 });
    expect(checkJourneyCompletion("x".repeat(5001))).toEqual({ ok: false, reason: "long", length: 5001, excess: 1 });
  });

  describe("SQLite queries without sequential locks", () => {
    beforeEach(async () => {
      store = await openOutboxDatabase();
      insertLevel("level-1", 1);
      insertLevel("level-2", 2);
      insertLevel("level-3", 3);
    });
    afterEach(async () => {
      await store.close();
    });

    it("opens all levels, allows out-of-order completion/drafts, enforces bounds, and preserves completed_at on edits", async () => {
      expect((await listReflectionJourneyLevels(store.db)).map((l) => l.status)).toEqual(["available", "available", "available"]);
      await completeReflectionJourneyLevel(store.db, "level-3", "a later reflection");
      await saveReflectionJourneyDraft(store.db, "level-2", "short");
      expect((await listReflectionJourneyLevels(store.db)).map((l) => l.status)).toEqual(["available", "draft", "completed"]);
      expect(entryRow("level-1")).toBeUndefined();
      expect(entryRow("level-2")).toMatchObject({ status: "draft", response_text: "short" });
      expect(await getReflectionJourneySummary(store.db)).toMatchObject({ totalLevels: 3, completedLevels: 1, currentLevelId: "level-2" });

      await expect(saveReflectionJourneyDraft(store.db, "level-1", "tiny")).resolves.toMatchObject({ status: "draft" });
      await expect(completeReflectionJourneyLevel(store.db, "level-1", "tiny")).rejects.toThrow("at least 10");
      await expect(completeReflectionJourneyLevel(store.db, "level-1", "x".repeat(5001))).rejects.toThrow("5000");
      expect(entryRow("level-1")).toMatchObject({ status: "draft", response_text: "tiny" });

      await completeReflectionJourneyLevel(store.db, "level-1", "first full reflection");
      const completedAt = entryRow("level-1")?.completed_at;
      expect(completedAt).toBeTruthy();
      await completeReflectionJourneyLevel(store.db, "level-1", "an edited full reflection");
      expect(entryRow("level-1")).toMatchObject({ status: "completed", response_text: "an edited full reflection", completed_at: completedAt });
      await expect(saveReflectionJourneyDraft(store.db, "level-1", "short")).rejects.toThrow("at least 10");
      expect(entryRow("level-1")?.response_text).toBe("an edited full reflection");
    });
  });
});
