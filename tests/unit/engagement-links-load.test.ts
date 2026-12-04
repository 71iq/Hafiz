import { backgroundIntervalMinutes, LINKED_INTERVAL_MINUTES } from "@/lib/engagement/background";
import {
  joinLink,
  leaveLink,
  linksEnabled,
  redeemParentCode,
  refreshLinks,
  resetLinkPullForTests,
  resetLinksFlagForTests,
  sendLinkCheer,
  subscribeLinksChanged,
} from "@/lib/engagement/links-load";
import { LINK_CACHE_KEY, LINK_TOKEN_KEY, readLinkCache } from "@/lib/engagement/links-read";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * Engagement 6.9 and 3.13 on the network side: offline keeps the last pull, a signed-out or switched
 * account never keeps another account's links, the server flag gates everything, a child device
 * stores its token before anything else, and leaving removes the link on the next pull.
 */
const mockAuth = { user: { id: "user-a" } as { id: string } | null };
jest.mock("@/lib/auth/store", () => ({ useAuthStore: { getState: () => mockAuth } }));
jest.mock("@/lib/social/owner", () => ({
  captureSocialOwner: (userId: string) => (mockAuth.user?.id === userId ? { userId, isCurrent: () => true } : null),
}));
const mockRpc = jest.fn();
jest.mock("@/lib/social/remote", () => ({
  callSocialRpcRaw: (...args: unknown[]) => mockRpc(...args),
  socialFailureOf: (error: unknown) => (error as { failure?: unknown }).failure ?? { kind: "failed" },
}));
const mockInvoke = jest.fn();
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabase: { functions: { invoke: (...args: unknown[]) => mockInvoke(...args) } },
}));
let mockProfile: "self" | "child" = "self";
jest.mock("@/lib/habit/queries", () => ({
  loadHabitOverview: async () => ({
    today: "2026-12-04",
    days: [{ localDate: "2026-12-03", status: "done", fullMet: false }],
    settings: { profile: mockProfile, pause: null, restWeekdays: null, showStreak: true },
    streak: { makeUpPending: false, length: 4, doneToday: false },
  }),
}));

const NOW = new Date("2026-12-04T12:00:00.000Z");
const LINK = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "buddy",
  role: "buddy",
  name: "Maryam",
  child: false,
  other_kept_today: true,
  recited_today: null,
  together: null,
  other_streak: null,
  share_kept: true,
  share_together: true,
  cheers_in: [],
  cheers_sent: [],
  created_at: "2026-11-01T10:00:00Z",
};
const offline = Object.assign(new Error("offline"), { failure: { kind: "offline" } });
const RESTORE_KEY = (userId: string) => `sync_account_restore_${userId}_20260614_account_restore_v1`;

function server(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  mockRpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    const handler = handlers[fn];
    if (!handler) throw new Error(`unexpected ${fn}`);
    return handler(args);
  });
}

describe("links on the network (6.9, P-01)", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
    mockRpc.mockReset();
    mockInvoke.mockReset();
    resetLinksFlagForTests();
    resetLinkPullForTests();
    mockAuth.user = { id: "user-a" };
    mockProfile = "self";
    // This account's restore is done and a sync pull ran in this run, so its days may be posted.
    setting(RESTORE_KEY("user-a"), "true");
    setting("last_pull_at", NOW.toISOString());
  });
  const setting = (key: string, value: string) =>
    store.sql
      .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
      .run(key, value, NOW.toISOString());
  afterEach(async () => {
    await store.close();
  });

  it("posts the settled days, then stores the pull for this account", async () => {
    const posted: unknown[] = [];
    server({
      links_enabled: () => true,
      link_post_days: (args) => {
        posted.push(args);
        return { ok: true, written: 30 };
      },
      link_view: () => ({ ok: true, links: [LINK] }),
    });
    const changed = jest.fn();
    const unsubscribe = subscribeLinksChanged(changed);
    const cache = await refreshLinks(store.db, { now: NOW, force: true });
    unsubscribe();
    expect(cache).toMatchObject({
      mode: "account",
      userId: "user-a",
      links: [{ name: "Maryam", otherKeptToday: true }],
    });
    expect(posted).toHaveLength(1);
    expect((posted[0] as { day_rows: unknown[] }).day_rows).toHaveLength(30);
    expect(changed).toHaveBeenCalledTimes(1);
    // The order matters: the view comes after this device's own post.
    expect(mockRpc.mock.calls.map((call) => call[0])).toEqual(["links_enabled", "link_post_days", "link_view"]);
  });

  it("posts no days before this account's restore and a sync pull in this run, then posts after the sync", async () => {
    const posted: unknown[] = [];
    server({
      links_enabled: () => true,
      link_post_days: (args) => {
        posted.push(args);
        return { ok: true, written: 30 };
      },
      link_view: () => ({ ok: true, links: [LINK] }),
    });
    // A new phone: the restore has not finished (it may wait for consent). The pull still reads links.
    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(RESTORE_KEY("user-a"));
    expect((await refreshLinks(store.db, { now: NOW }))?.links).toHaveLength(1);
    expect(posted).toHaveLength(0);
    // A restore waiting for consent stores a pause; still no post.
    setting(RESTORE_KEY("user-a"), "true");
    setting(
      "device_sync_restore_pause_user-a",
      JSON.stringify({ version: 1, state: "pending_consent", updated_at: NOW.toISOString() }),
    );
    await refreshLinks(store.db, { now: NOW });
    expect(posted).toHaveLength(0);
    // A stale web copy: the last sync pull started before this run.
    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run("device_sync_restore_pause_user-a");
    setting("last_pull_at", "2026-11-20T08:00:00.000Z");
    await refreshLinks(store.db, { now: NOW });
    expect(posted).toHaveLength(0);
    // The sync pull finishes; the next pull (not forced, within 5 minutes) posts at once.
    setting("last_pull_at", new Date(NOW.getTime() + 30_000).toISOString());
    await refreshLinks(store.db, { now: new Date(NOW.getTime() + 60_000) });
    expect(posted).toHaveLength(1);
  });

  it("posts after the first sync even when a pull ran before the auth store had a user (GR1-04)", async () => {
    const posted: unknown[] = [];
    server({
      links_enabled: () => true,
      link_post_days: (args) => {
        posted.push(args);
        return { ok: true, written: 30 };
      },
      link_view: () => ({ ok: true, links: [LINK] }),
    });
    // A reload: SQLite is ready before getSession restores the user, and this run has not synced yet.
    setting("last_pull_at", "2026-11-20T08:00:00.000Z");
    mockAuth.user = null;
    await refreshLinks(store.db, { now: NOW, force: true });
    // The user arrives; the forced pull cannot post before the sync.
    mockAuth.user = { id: "user-a" };
    await refreshLinks(store.db, { now: new Date(NOW.getTime() + 10_000), force: true });
    expect(posted).toHaveLength(0);
    // The sync finishes and the sync-pulled pull (not forced, within 5 minutes) posts.
    setting("last_pull_at", new Date(NOW.getTime() + 20_000).toISOString());
    await refreshLinks(store.db, { now: new Date(NOW.getTime() + 30_000) });
    expect(posted).toHaveLength(1);
  });

  it("pulls again after a running pull that did not post, so the sync-pulled pull posts (GR1-04)", async () => {
    const posted: unknown[] = [];
    let releaseView: () => void = () => undefined;
    let viewAsked: () => void = () => undefined;
    const viewHeld = new Promise<void>((resolve) => (viewAsked = resolve));
    let views = 0;
    server({
      links_enabled: () => true,
      link_post_days: (args) => {
        posted.push(args);
        return { ok: true, written: 30 };
      },
      link_view: () => {
        views += 1;
        if (views > 1) return { ok: true, links: [LINK] };
        viewAsked();
        return new Promise((resolve) => (releaseView = () => resolve({ ok: true, links: [LINK] })));
      },
    });
    // The startup pull reads the old last_pull_at, so it does not post, and waits on link_view.
    setting("last_pull_at", "2026-11-20T08:00:00.000Z");
    const startup = refreshLinks(store.db, { now: NOW, force: true });
    await viewHeld;
    // A quick sync finishes during that wait and announces its pull.
    setting("last_pull_at", new Date(NOW.getTime() + 5_000).toISOString());
    const afterSync = refreshLinks(store.db, { now: new Date(NOW.getTime() + 10_000) });
    releaseView();
    await startup;
    expect((await afterSync)?.links).toHaveLength(1);
    expect(posted).toHaveLength(1);
    // Calls made while a posting pull runs still share it.
    mockRpc.mockClear();
    const first = refreshLinks(store.db, { now: new Date(NOW.getTime() + 3_600_000), force: true });
    const second = refreshLinks(store.db, { now: new Date(NOW.getTime() + 3_600_000), force: true });
    await Promise.all([first, second]);
    expect(mockRpc.mock.calls.filter((call) => call[0] === "link_post_days")).toHaveLength(1);
  });

  it("sends a zone Postgres reads the intended way when the device has no zone name", async () => {
    const posted: { tz: string }[] = [];
    server({
      links_enabled: () => true,
      link_post_days: (args) => {
        posted.push(args as { tz: string });
        return { ok: true };
      },
      link_view: () => ({ ok: true, links: [LINK] }),
    });
    const options = jest
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockReturnValue({ timeZone: "" } as Intl.ResolvedDateTimeFormatOptions);
    const offset = jest.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-180);
    try {
      await refreshLinks(store.db, { now: NOW, force: true });
    } finally {
      options.mockRestore();
      offset.mockRestore();
    }
    // UTC+3. Postgres reads "UTC+03:00" as three hours west of Greenwich.
    expect(posted[0].tz).toBe("UTC-03:00");
  });

  it("keeps the last pull while offline, so Home and reminders still read it", async () => {
    server({
      links_enabled: () => true,
      link_post_days: () => ({ ok: true }),
      link_view: () => ({ ok: true, links: [LINK] }),
    });
    await refreshLinks(store.db, { now: NOW, force: true });
    mockRpc.mockImplementation(async (fn: string) => {
      if (fn === "links_enabled") return true;
      throw offline;
    });
    const kept = await refreshLinks(store.db, { now: new Date(NOW.getTime() + 3_600_000), force: true });
    expect(kept?.links).toHaveLength(1);
    expect((await readLinkCache(store.db))?.links).toHaveLength(1);
    // A new app run that starts offline cannot ask the flag yet, and still keeps the pull.
    resetLinksFlagForTests();
    mockRpc.mockRejectedValue(offline);
    expect(
      (await refreshLinks(store.db, { now: new Date(NOW.getTime() + 7_200_000), force: true }))?.links,
    ).toHaveLength(1);
    expect((await readLinkCache(store.db))?.links).toHaveLength(1);
  });

  it("clears the pull when signed out, so the next account never sees it", async () => {
    server({
      links_enabled: () => true,
      link_post_days: () => ({ ok: true }),
      link_view: () => ({ ok: true, links: [LINK] }),
    });
    await refreshLinks(store.db, { now: NOW, force: true });
    mockAuth.user = null;
    expect(await refreshLinks(store.db, { now: NOW, force: true })).toBeNull();
    expect(await readLinkCache(store.db)).toBeNull();
  });

  it("does nothing while links_enabled is off, or on a server without links", async () => {
    server({ links_enabled: () => false });
    expect(await linksEnabled()).toBe(false);
    expect(await refreshLinks(store.db, { now: NOW, force: true })).toBeNull();
    expect(mockRpc.mock.calls.map((call) => call[0])).toEqual(["links_enabled"]);
    resetLinksFlagForTests();
    mockRpc.mockRejectedValue(new Error("Could not find the function public.links_enabled"));
    expect(await linksEnabled()).toBe(false);
  });

  it("pulls at most every 5 minutes from the foreground", async () => {
    server({
      links_enabled: () => true,
      link_post_days: () => ({ ok: true }),
      link_view: () => ({ ok: true, links: [LINK] }),
    });
    await refreshLinks(store.db, { now: NOW });
    await refreshLinks(store.db, { now: new Date(NOW.getTime() + 60_000) });
    expect(mockRpc.mock.calls.filter((call) => call[0] === "link_view")).toHaveLength(1);
    await refreshLinks(store.db, { now: new Date(NOW.getTime() + 6 * 60_000) });
    expect(mockRpc.mock.calls.filter((call) => call[0] === "link_view")).toHaveLength(2);
  });

  it("removes a link after Leave, and the interval returns to daily with none left", async () => {
    let links = [LINK];
    server({
      links_enabled: () => true,
      link_post_days: () => ({ ok: true }),
      link_view: () => ({ ok: true, links }),
      link_leave: () => {
        links = [];
        return { ok: true };
      },
    });
    const first = await refreshLinks(store.db, { now: NOW, force: true });
    expect(backgroundIntervalMinutes(first?.links.length ?? 0)).toBe(LINKED_INTERVAL_MINUTES);
    expect(await leaveLink(store.db, LINK.id, { userId: "user-a", child: false })).toEqual({ ok: true });
    const after = await readLinkCache(store.db);
    expect(after?.links).toEqual([]);
    expect(backgroundIntervalMinutes(after?.links.length ?? 0)).toBe(24 * 60);
  });

  it("passes the server's refusals on: a wrong code, a full link list, one cheer a day", async () => {
    server({
      links_enabled: () => true,
      link_join: () => ({ ok: false, error: "invalid_code" }),
      link_send_cheer: () => ({ ok: false, error: "already_sent" }),
      link_post_days: () => ({ ok: true }),
      link_view: () => ({ ok: true, links: [LINK] }),
    });
    expect(await joinLink(store.db, "ABCDEF")).toEqual({ ok: false, error: "invalid_code" });
    expect(await sendLinkCheer(store.db, LINK.id, "wave", "2026-12-04")).toEqual({ ok: false, error: "already_sent" });
    mockAuth.user = null;
    expect(await joinLink(store.db, "ABCDEF")).toEqual({ ok: false, error: "signed_out" });
  });

  it("stores a child device's token before it pulls, and posts and pulls only through link-days", async () => {
    mockProfile = "child";
    mockAuth.user = null;
    server({ links_enabled: () => true });
    const token = "T".repeat(43);
    mockInvoke.mockImplementation(async (fn: string, { body }: { body: Record<string, unknown> }) => {
      if (fn === "link-redeem") return { data: { ok: true, link_id: LINK.id, token }, error: null };
      if (body.action === "post") return { data: { ok: true, written: 30 }, error: null };
      if (body.action === "pull") {
        expect(body.token).toBe(token);
        return {
          data: {
            ok: true,
            links: [
              { id: LINK.id, kind: "parent", role: "child", name: "Ahmad", cheers_in: [], created_at: LINK.created_at },
            ],
          },
          error: null,
        };
      }
      throw new Error(`unexpected ${fn}`);
    });
    expect(await redeemParentCode(store.db, "K7Q2MXAB")).toEqual({ ok: true });
    const saved = store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(LINK_TOKEN_KEY) as {
      value: string;
    };
    expect(saved.value).toBe(token);
    expect((await readLinkCache(store.db))?.mode).toBe("device");
    // The post carries the child's streak for its parent, and no account RPC ran.
    const post = mockInvoke.mock.calls.find(
      (call) => (call[1] as { body: { action?: string } }).body.action === "post",
    )!;
    expect((post[1] as { body: { streak: number } }).body.streak).toBe(4);
    expect(mockRpc.mock.calls.map((call) => call[0])).toEqual(["links_enabled"]);
  });

  it("forgets a child device's links when its token is unknown to the server", async () => {
    mockProfile = "child";
    server({ links_enabled: () => true });
    store.sql
      .prepare("INSERT INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
      .run(LINK_TOKEN_KEY, "T".repeat(43), NOW.toISOString());
    store.sql
      .prepare("INSERT INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
      .run(
        LINK_CACHE_KEY,
        JSON.stringify({ mode: "device", userId: null, fetchedAt: NOW.toISOString(), links: [] }),
        NOW.toISOString(),
      );
    mockInvoke.mockResolvedValue({ data: { ok: false, error: "unknown_device" }, error: null });
    expect(await refreshLinks(store.db, { now: NOW, force: true })).toBeNull();
    expect(await readLinkCache(store.db)).toBeNull();
  });
});
