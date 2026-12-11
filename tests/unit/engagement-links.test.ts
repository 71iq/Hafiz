/**
 * WP-21 links on device (D-51, D-52, P-14, GR1-03/04/06), network pull/post/child token flows,
 * and Edge Functions link-redeem / link-days + Caddy gateway routes.
 */
import crypto from "node:crypto";
import vm from "node:vm";
import ts from "typescript";
import { isSyncableUserSetting } from "@/lib/database/user-settings";
import { backgroundIntervalMinutes, LINKED_INTERVAL_MINUTES } from "@/lib/engagement/background";
import { linkReadFacts } from "@/lib/engagement/lifecycle";
import {
  buddiesKeptToday, cheerChoices, cheeredToday, cheersToday, linkDayRows, linkOffers, linksFor,
  linkZoneName, parseAccountLinks, parseDeviceLinks, plannerCheer, togetherForBuddy,
  togetherMilestoneKey, togetherMilestones, type LinkCache, type LinkView,
} from "@/lib/engagement/links";
import {
  joinLink, leaveLink, linksEnabled, redeemParentCode, refreshLinks,
  resetLinkPullForTests, resetLinksFlagForTests, sendLinkCheer, subscribeLinksChanged,
} from "@/lib/engagement/links-load";
import {
  LINK_CACHE_KEY, LINK_CHEERS_OFF_KEY, LINK_CUES_KEY, LINK_MILESTONES_SEEN_KEY, LINK_TOKEN_KEY,
  markTogetherMilestone, readLinkCache, readLinkSurfaces, recordCheerSlot,
} from "@/lib/engagement/links-read";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { Weekday } from "@/lib/habit/rest-days";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { readSource } from "@/tests/jest/source-contract";

const mockAuth = { user: { id: "user-a" } as { id: string } | null };
const mockRpc = jest.fn();
const mockInvoke = jest.fn();
let mockProfile: "self" | "child" = "self";

jest.mock("@/lib/auth/store", () => ({ useAuthStore: { getState: () => mockAuth } }));
jest.mock("@/lib/social/owner", () => ({ captureSocialOwner: (userId: string) => (mockAuth.user?.id === userId ? { userId, isCurrent: () => true } : null) }));
jest.mock("@/lib/social/remote", () => ({
  callSocialRpcRaw: (...args: unknown[]) => mockRpc(...args),
  socialFailureOf: (error: unknown) => (error as { failure?: unknown }).failure ?? { kind: "failed" },
}));
jest.mock("@/lib/supabase", () => ({ isSupabaseConfigured: () => true, supabase: { functions: { invoke: (...args: unknown[]) => mockInvoke(...args) } } }));
jest.mock("@/lib/habit/queries", () => ({
  loadHabitOverview: async () => ({
    today: "2026-12-04",
    days: [{ localDate: "2026-12-03", status: "done", fullMet: false }],
    settings: { profile: mockProfile, pause: null, restWeekdays: null, showStreak: true },
    streak: { makeUpPending: false, length: 4, doneToday: false },
  }),
}));

const TODAY: LocalDate = "2026-12-04";
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const link = (o: Partial<LinkView> = {}): LinkView => ({
  id: ID(1), kind: "buddy", role: "buddy", name: "Maryam", child: false, otherKeptToday: true, recitedToday: null,
  together: { days: 12, through: addDays(TODAY, -1), onHold: false }, otherStreak: null, shareKept: true, shareTogether: true,
  cheersIn: [], cheersSent: [], createdAt: "2026-11-01T10:00:00.000Z", ...o,
});
const dayEntries = (entries: Record<LocalDate, DayStatus>): HabitDay[] =>
  Object.entries(entries).map(([localDate, status]) => ({ localDate, status, fullMet: false }));

describe("links pure logic: day rows, parsing, visibility, cheers, buddy cues, milestones & zone", () => {
  it("builds 30 posted day rows with privacy masking, pause/rest, finality, earn-back, recited & zone", () => {
    const base = { today: TODAY, pause: null, rest: null, makeUpPending: false, recitedToday: false };
    const rowOn = (rows: ReturnType<typeof linkDayRows>, d: LocalDate) => rows.find((r) => r.local_date === d)!;
    const empty = linkDayRows({ ...base, days: [] });
    expect([empty.length, empty[0].local_date, empty[29].local_date]).toEqual([30, addDays(TODAY, -29), TODAY]);

    const covered = linkDayRows({ ...base, days: dayEntries({ [addDays(TODAY, -6)]: "done", [addDays(TODAY, -5)]: "made_up", [addDays(TODAY, -4)]: "grace", [addDays(TODAY, -3)]: "excused", [addDays(TODAY, -2)]: "earned_back" }) });
    for (let o = -6; o <= -2; o += 1) expect(rowOn(covered, addDays(TODAY, o)).state).toBe("kept");
    expect(rowOn(covered, addDays(TODAY, -1)).state).toBe("open");

    const restDate = addDays(TODAY, -3);
    const weekday = new Date(`${restDate}T12:00:00Z`).getUTCDay() as Weekday;
    const pr = linkDayRows({ ...base, days: dayEntries({ [addDays(TODAY, -8)]: "paused", [restDate]: "paused" }), pause: { start: addDays(TODAY, -9), end: addDays(TODAY, -7) }, rest: { from: addDays(TODAY, -60), weekdays: [weekday], previous: null } });
    expect([rowOn(pr, addDays(TODAY, -9)).state, rowOn(pr, addDays(TODAY, -8)).state, rowOn(pr, restDate).state]).toEqual(["held", "held", "kept"]);

    const pending = linkDayRows({ ...base, days: [], makeUpPending: true });
    expect([rowOn(pending, addDays(TODAY, -2)).final, rowOn(pending, addDays(TODAY, -1)).final, rowOn(pending, TODAY).final]).toEqual([true, false, false]);
    expect(rowOn(empty, addDays(TODAY, -1))).toMatchObject({ state: "open", final: true });

    const missed = addDays(TODAY, -3);
    expect(rowOn(linkDayRows({ ...base, days: dayEntries({ [addDays(TODAY, -4)]: "done" }) }), missed)).toMatchObject({ state: "open", final: true });
    expect(rowOn(linkDayRows({ ...base, days: dayEntries({ [addDays(TODAY, -4)]: "done", [missed]: "earned_back" }) }), missed)).toMatchObject({ state: "kept", final: true });
    expect([
      rowOn(linkDayRows({ ...base, days: dayEntries({ [TODAY]: "done" }) }), TODAY).state,
      rowOn(linkDayRows({ ...base, days: dayEntries({ [TODAY]: "excused" }) }), TODAY).state,
      rowOn(linkDayRows({ ...base, days: dayEntries({ [TODAY]: "grace" }) }), TODAY).state,
    ]).toEqual(["kept", "open", "open"]);
    expect(linkDayRows({ ...base, days: dayEntries({ [TODAY]: "done" }), recitedToday: true }).filter((r) => r.recited).map((r) => r.local_date)).toEqual([TODAY]);
    expect([linkZoneName("Asia/Riyadh"), linkZoneName("UTC+03:00"), linkZoneName("UTC-05:30")]).toEqual(["Asia/Riyadh", "UTC-03:00", "UTC+05:30"]);
  });

  it("validates server payloads, isolates accounts/children, computes cheers, buddy cues & together milestones", () => {
    const parsed = parseAccountLinks({
      ok: true,
      links: [{
        id: ID(1), kind: "buddy", role: "buddy", name: "Maryam", child: false, other_kept_today: true, recited_today: null,
        together: { days: 3, through: "2026-12-03", on_hold: false }, other_streak: null, share_kept: true, share_together: true,
        cheers_in: [{ kind: "wave", local_date: TODAY, at: "2026-12-04T09:00:00Z" }], cheers_sent: [], created_at: "2026-11-01T10:00:00Z",
      }],
    });
    expect(parsed?.[0]).toMatchObject({ otherKeptToday: true, together: { days: 3, onHold: false }, cheersIn: [{ kind: "wave" }] });
    expect([parseAccountLinks({ ok: true, links: [{ id: "not-a-uuid" }] }), parseAccountLinks({ ok: false, error: "disabled" })]).toEqual([null, null]);
    expect(parseAccountLinks({ ok: true, links: [{ id: ID(3), kind: "teacher", role: "learner", name: "Ustadha Huda", child: false, other_kept_today: true, recited_today: null, together: null, other_streak: null, share_kept: true, share_together: true, cheers_in: [], cheers_sent: [], created_at: "2026-11-01T10:00:00Z" }] })?.[0].otherKeptToday).toBeNull();
    expect(parseDeviceLinks({ ok: true, links: [{ id: ID(2), kind: "parent", role: "child", name: "Ahmad", cheers_in: [], created_at: "2026-11-01T10:00:00Z" }] })?.[0]).toMatchObject({ kind: "parent", role: "child", otherKeptToday: null, together: null });

    const account: LinkCache = { mode: "account", userId: "user-a", fetchedAt: `${TODAY}T08:00:00.000Z`, links: [link(), link({ id: ID(2), kind: "teacher", role: "learner" })] };
    const device: LinkCache = { mode: "device", userId: null, fetchedAt: `${TODAY}T08:00:00.000Z`, links: [link({ kind: "parent", role: "child" })] };
    expect([
      linksFor(account, { userId: "user-a", child: false }).length,
      linksFor(account, { userId: "user-b", child: false }),
      linksFor(account, { userId: null, child: false }),
      linksFor(account, { userId: "user-a", child: true }).map((i) => i.kind),
      linksFor(device, { userId: null, child: true }).length,
      linksFor(device, { userId: "user-a", child: false }),
    ]).toEqual([2, [], [], ["teacher"], 1, []]);
    expect(linkOffers({ links: [], child: true, signedIn: false })).toEqual({ buddy: false, teacher: false, childDevice: false, parentCode: true, childTeacher: false });
    expect(linkOffers({ links: device.links, child: true, signedIn: false })).toMatchObject({ parentCode: false, childTeacher: true });
    expect(linkOffers({ links: [link({ id: ID(1) }), link({ id: ID(2) }), link({ id: ID(3) })], child: false, signedIn: true })).toMatchObject({ buddy: false, teacher: true, childDevice: true });
    expect(linkOffers({ links: [], child: false, signedIn: false })).toMatchObject({ buddy: false, teacher: false, childDevice: false });

    const dateOf = (d: Date) => d.toISOString().slice(0, 10);
    const cheers = cheersToday([
      link({ cheersIn: [{ kind: "cheer", localDate: TODAY, at: `${TODAY}T15:00:00.000Z` }, { kind: "wave", localDate: addDays(TODAY, -1), at: `${addDays(TODAY, -1)}T22:00:00.000Z` }] }),
      link({ id: ID(2), kind: "teacher", role: "learner", name: "Ustadha Huda", cheersIn: [{ kind: "heard", localDate: TODAY, at: `${TODAY}T09:00:00.000Z` }] }),
    ], { today: TODAY, dateOf });
    expect(cheers.map((c) => [c.kind, c.from])).toEqual([["heard", "Ustadha Huda"], ["cheer", "Maryam"]]);
    expect(plannerCheer(cheers)).toEqual({ kind: "cheer", from: "Maryam", key: `${ID(1)}|${TODAY}T15:00:00.000Z`, until: null });
    expect(plannerCheer(cheers.filter((c) => c.kind === "heard"))).toBeNull();
    expect([
      cheerChoices(link(), false), cheerChoices(link(), true),
      cheerChoices(link({ kind: "teacher", role: "teacher" }), true), cheerChoices(link({ kind: "parent", role: "parent" }), true),
      cheerChoices(link({ kind: "teacher", role: "learner" }), true), cheerChoices(link({ kind: "parent", role: "child" }), true),
      cheeredToday(link({ cheersSent: [TODAY] }), TODAY), cheeredToday(link({ cheersSent: [addDays(TODAY, -1)] }), TODAY),
    ]).toEqual([["wave", "cheer"], ["wave", "together", "cheer"], ["cheer", "heard"], ["cheer"], [], [], true, false]);

    expect([
      buddiesKeptToday([link()], new Set()), buddiesKeptToday([link()], new Set([ID(1)])),
      buddiesKeptToday([link({ otherKeptToday: null })], new Set()), buddiesKeptToday([link({ kind: "teacher", role: "learner" })], new Set()),
      togetherForBuddy([link()], "Maryam"), togetherForBuddy([link({ together: null })], "Maryam"),
      togetherForBuddy([link({ together: { days: 12, through: TODAY, onHold: true } })], "Maryam"),
    ]).toEqual([["Maryam"], [], [], [], 12, null, null]);

    const atDays = (n: number, extra: Partial<LinkView["together"] & object> = {}) => link({ together: { days: n, through: addDays(TODAY, -1), onHold: false, ...extra } });
    const none = new Map<string, LocalDate>();
    expect(togetherMilestones([atDays(6)], none, TODAY)).toEqual([]);
    expect(togetherMilestones([atDays(7)], none, TODAY)).toEqual([{ linkId: ID(1), name: "Maryam", days: 7, key: togetherMilestoneKey(ID(1), 7) }]);
    expect([
      togetherMilestones([atDays(13)], none, TODAY).map((m) => m.days), togetherMilestones([atDays(14)], none, TODAY),
      togetherMilestones([atDays(31)], none, TODAY).map((m) => m.days), togetherMilestones([atDays(100)], none, TODAY).map((m) => m.days),
      togetherMilestones([atDays(7, { onHold: true })], none, TODAY), togetherMilestones([link({ together: null })], none, TODAY),
      togetherMilestones([link({ kind: "teacher", role: "learner", together: { days: 7, through: TODAY, onHold: false } })], none, TODAY),
      togetherMilestoneKey(ID(1), 7),
    ]).toEqual([[7], [], [30], [100], [], [], [], `habit_celebrated_link${ID(1)}_7`]);
    const k30 = togetherMilestoneKey(ID(1), 30);
    expect([togetherMilestones([atDays(30)], new Map([[k30, TODAY]]), TODAY).length, togetherMilestones([atDays(31)], new Map([[k30, addDays(TODAY, -1)]]), TODAY)]).toEqual([1, []]);

    const run = (end: LocalDate, len: number): HabitDay[] => Array.from({ length: len }, (_, i) => ({ localDate: addDays(end, -(len - 1 - i)), status: "done", fullMet: false }));
    const back = [...run(addDays(TODAY, -12), 5), ...run(addDays(TODAY, -2), 3)];
    expect([
      linkReadFacts([], TODAY), linkReadFacts(run(addDays(TODAY, -1), 10), TODAY),
      linkReadFacts(run(addDays(TODAY, -3), 10), TODAY).hold, linkReadFacts(back, TODAY).hold,
      linkReadFacts(back, addDays(TODAY, 4)).hold, linkReadFacts([...back, ...run(addDays(TODAY, 5), 6)], addDays(TODAY, 5)).hold,
    ]).toEqual([{ hold: false, lastKept: null }, { hold: false, lastKept: addDays(TODAY, -1) }, true, true, true, false]);
  });
});

describe("stored link pull offline (P-01) & network refresh/redeem/leave", () => {
  const NOW = new Date(`${TODAY}T12:00:00.000Z`);
  const EVENING = new Date(`${TODAY}T18:00:00.000Z`);
  const dateOf = (d: Date) => d.toISOString().slice(0, 10);
  const RESTORE_KEY = (u: string) => `sync_account_restore_${u}_20260614_account_restore_v1`;
  const SERVER_LINK = {
    id: ID(1), kind: "buddy", role: "buddy", name: "Maryam", child: false, other_kept_today: true, recited_today: null,
    together: null, other_streak: null, share_kept: true, share_together: true, cheers_in: [], cheers_sent: [], created_at: "2026-11-01T10:00:00Z",
  };
  const offline = Object.assign(new Error("offline"), { failure: { kind: "offline" } });

  let store: OutboxDatabase;
  const saveJson = (key: string, val: unknown) => store.sql.prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)").run(key, JSON.stringify(val), NOW.toISOString());
  const saveStr = (key: string, val: string) => store.sql.prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)").run(key, val, NOW.toISOString());
  const cache = (fetchedAt: string, links: LinkView[] = [link()]): LinkCache => ({ mode: "account", userId: "user-a", fetchedAt, links });
  const server = (handlers: Record<string, (args: Record<string, unknown>) => unknown>) =>
    mockRpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (!handlers[fn]) throw new Error(`unexpected ${fn}`);
      return handlers[fn](args);
    });

  beforeEach(async () => {
    store = await openOutboxDatabase();
    mockRpc.mockReset();
    mockInvoke.mockReset();
    resetLinksFlagForTests();
    resetLinkPullForTests();
    mockAuth.user = { id: "user-a" };
    mockProfile = "self";
    saveStr(RESTORE_KEY("user-a"), "true");
    saveStr("last_pull_at", NOW.toISOString());
  });
  afterEach(async () => { await store.close(); });

  it("offline readLinkSurfaces: empty, today pull, stale, keptToday/per-link switches, milestones, cheers, hold & wave expiry", async () => {
    expect(await readLinkSurfaces(store.db, { child: false, keptToday: false, now: EVENING, dateOf, userId: "user-a" })).toMatchObject({ links: [], buddy: null });

    saveJson(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`));
    expect(await readLinkSurfaces(store.db, { child: false, keptToday: false, now: EVENING, dateOf, userId: "user-a" })).toMatchObject({ homeBuddies: ["Maryam"], buddy: { name: "Maryam", togetherDays: 12 }, stale: false });
    expect((await readLinkSurfaces(store.db, { child: false, keptToday: false, now: EVENING, dateOf, userId: "user-b" })).links).toEqual([]);
    expect((await readLinkSurfaces(store.db, { child: false, keptToday: true, now: EVENING, dateOf, userId: "user-a" })).buddy).toBeNull();
    saveJson(LINK_CUES_KEY, [ID(1)]);
    expect(await readLinkSurfaces(store.db, { child: false, keptToday: false, now: EVENING, dateOf, userId: "user-a" })).toMatchObject({ buddy: null, homeBuddies: ["Maryam"] });
    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(LINK_CUES_KEY);

    saveJson(LINK_CACHE_KEY, cache(`${addDays(TODAY, -1)}T20:00:00.000Z`));
    expect(await readLinkSurfaces(store.db, { child: false, keptToday: false, now: EVENING, dateOf, userId: "user-a" })).toMatchObject({ homeBuddies: [], buddy: null, stale: true });

    // Together milestone + hold + cross-device sync
    saveJson(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`, [link({ together: { days: 30, through: TODAY, onHold: false } })]));
    const readM = (hold = false) => readLinkSurfaces(store.db, { child: false, keptToday: false, now: EVENING, dateOf, userId: "user-a", hold });
    expect([(await readM()).togetherMilestones.map((m) => m.days), (await readM(true)).togetherMilestones]).toEqual([[30], []]);
    saveStr(togetherMilestoneKey(ID(1), 30), `${TODAY}T17:00:00.000Z`);
    expect((await readM()).togetherMilestones).toHaveLength(1);
    saveStr(togetherMilestoneKey(ID(1), 30), `${addDays(TODAY, -1)}T17:00:00.000Z`);
    expect((await readM()).togetherMilestones).toEqual([]);

    const k7 = togetherMilestoneKey(ID(1), 7);
    saveJson(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`, [link({ together: { days: 7, through: TODAY, onHold: false } })]));
    expect((await readM()).togetherMilestones).toHaveLength(1);
    await markTogetherMilestone(store.db, k7, { now: EVENING, dateOf });
    const tomorrow = addDays(TODAY, 1);
    saveStr(k7, `${tomorrow}T09:00:00.000Z`);
    saveJson(LINK_CACHE_KEY, cache(`${tomorrow}T16:00:00.000Z`, [link({ together: { days: 8, through: tomorrow, onHold: false } })]));
    expect((await readLinkSurfaces(store.db, { child: false, keptToday: false, now: new Date(`${tomorrow}T18:00:00.000Z`), dateOf, userId: "user-a" })).togetherMilestones).toEqual([]);
    expect(isSyncableUserSetting(LINK_MILESTONES_SEEN_KEY)).toBe(false);

    // Cheers: kept day, single reminder slot, hold, per-link off switch, 3-day away wave
    const waveAt = `${TODAY}T08:00:00.000Z`;
    saveJson(LINK_CACHE_KEY, cache(`${TODAY}T08:30:00.000Z`, [link({ cheersIn: [{ kind: "wave", localDate: TODAY, at: waveAt }] })]));
    const readAt = (iso: string, extra: Partial<Parameters<typeof readLinkSurfaces>[1]> = {}) =>
      readLinkSurfaces(store.db, { child: false, keptToday: false, now: new Date(iso), dateOf, userId: "user-a", ...extra });
    const morn = await readAt(`${TODAY}T09:00:00.000Z`);
    expect(morn.plannerCheer).toEqual({ kind: "wave", from: "Maryam", key: `${ID(1)}|${waveAt}`, until: "2026-12-07T08:00:00.000Z" });
    expect(await readAt(`${TODAY}T09:00:00.000Z`, { keptToday: true })).toMatchObject({ cheers: [expect.anything()], plannerCheer: null });
    await recordCheerSlot(store.db, morn.plannerCheer!.key, new Date(`${TODAY}T10:00:00.000Z`), new Date(`${TODAY}T09:00:00.000Z`));
    expect((await readAt(`${TODAY}T09:30:00.000Z`)).plannerCheer?.kind).toBe("wave");
    expect(await readAt(`${TODAY}T14:00:00.000Z`)).toMatchObject({ plannerCheer: null, cheers: [expect.anything()] });
    await recordCheerSlot(store.db, morn.plannerCheer!.key, new Date(`${TODAY}T20:30:00.000Z`), new Date(`${TODAY}T14:00:00.000Z`));
    expect((await readAt(`${TODAY}T14:05:00.000Z`)).plannerCheer).toBeNull();
    saveJson(LINK_CACHE_KEY, cache(`${TODAY}T15:30:00.000Z`, [link({ cheersIn: [{ kind: "wave", localDate: TODAY, at: waveAt }, { kind: "cheer", localDate: TODAY, at: `${TODAY}T15:00:00.000Z` }] })]));
    expect((await readAt(`${TODAY}T16:00:00.000Z`)).plannerCheer?.kind).toBe("cheer");

    saveJson(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`, [link({ cheersIn: [{ kind: "wave", localDate: TODAY, at: `${TODAY}T09:00:00.000Z` }, { kind: "together", localDate: TODAY, at: `${TODAY}T15:00:00.000Z` }] })]));
    expect(await readAt(`${TODAY}T18:00:00.000Z`, { hold: false })).toMatchObject({ homeBuddies: ["Maryam"], plannerCheer: { kind: "together" } });
    const held = await readAt(`${TODAY}T18:00:00.000Z`, { hold: true });
    expect([held.homeBuddies, held.buddy, held.cheers.map((c) => c.kind), held.plannerCheer?.kind]).toEqual([[], null, ["wave"], "wave"]);

    saveJson(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`, [
      link({ cheersIn: [{ kind: "cheer", localDate: TODAY, at: `${TODAY}T15:00:00.000Z` }] }),
      link({ id: ID(2), name: "Huda", otherKeptToday: false, cheersIn: [{ kind: "wave", localDate: TODAY, at: `${TODAY}T14:00:00.000Z` }] }),
    ]));
    saveJson(LINK_CHEERS_OFF_KEY, [ID(1)]);
    const muted = await readAt(`${TODAY}T18:00:00.000Z`);
    expect([muted.cheers.map((c) => c.from), muted.plannerCheer?.from, muted.homeBuddies]).toEqual([["Huda"], "Huda", ["Maryam"]]);
    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(LINK_CHEERS_OFF_KEY);

    const oldWave = `${addDays(TODAY, -2)}T10:00:00.000Z`;
    saveJson(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`, [link({ cheersIn: [{ kind: "wave", localDate: addDays(TODAY, -2), at: oldWave }, { kind: "cheer", localDate: addDays(TODAY, -1), at: `${addDays(TODAY, -1)}T10:00:00.000Z` }] })]));
    const away = await readAt(`${TODAY}T18:00:00.000Z`, { lastKept: addDays(TODAY, -5) });
    expect(away.cheers.map((c) => c.kind)).toEqual(["wave"]);
    expect(away.plannerCheer).toEqual({ kind: "wave", from: "Maryam", key: `${ID(1)}|${oldWave}`, until: new Date(Date.parse(oldWave) + 3 * 86_400_000).toISOString() });
    expect((await readAt(`${TODAY}T18:00:00.000Z`, { lastKept: addDays(TODAY, -1) })).cheers).toEqual([]);
    expect((await readLinkSurfaces(store.db, { child: false, keptToday: false, now: new Date(Date.parse(oldWave) + 3 * 86_400_000 + 1), dateOf, userId: "user-a", lastKept: null })).cheers).toEqual([]);
    await recordCheerSlot(store.db, away.plannerCheer!.key, new Date(`${TODAY}T17:00:00.000Z`), new Date(`${TODAY}T16:30:00.000Z`));
    expect((await readAt(`${TODAY}T18:00:00.000Z`, { lastKept: null })).plannerCheer).toBeNull();
  });

  it("network refresh: post/view ordering, sync/restore gates, concurrent pulls, POSIX tz, offline, throttle, leave & child token", async () => {
    const posted: Record<string, unknown>[] = [];
    let currentLinks = [SERVER_LINK];
    server({
      links_enabled: () => true,
      link_post_days: (a) => { posted.push(a); return { ok: true, written: 30 }; },
      link_view: () => ({ ok: true, links: currentLinks }),
      link_leave: () => { currentLinks = []; return { ok: true }; },
      link_join: () => ({ ok: false, error: "invalid_code" }),
      link_send_cheer: () => ({ ok: false, error: "already_sent" }),
    });

    const changed = jest.fn();
    const unsub = subscribeLinksChanged(changed);
    const cache1 = await refreshLinks(store.db, { now: NOW, force: true });
    unsub();
    expect(cache1).toMatchObject({ mode: "account", userId: "user-a", links: [{ name: "Maryam", otherKeptToday: true }] });
    expect([posted.length, (posted[0].day_rows as unknown[]).length, changed.mock.calls.length, mockRpc.mock.calls.map((c) => c[0])]).toEqual([1, 30, 1, ["links_enabled", "link_post_days", "link_view"]]);
    expect(backgroundIntervalMinutes(cache1?.links.length ?? 0)).toBe(LINKED_INTERVAL_MINUTES);

    // 5-min foreground throttle
    mockRpc.mockClear();
    await refreshLinks(store.db, { now: new Date(NOW.getTime() + 60_000) });
    expect(mockRpc.mock.calls.filter((c) => c[0] === "link_view")).toHaveLength(0);
    await refreshLinks(store.db, { now: new Date(NOW.getTime() + 6 * 60_000) });
    expect(mockRpc.mock.calls.filter((c) => c[0] === "link_view")).toHaveLength(1);

    // Fallback POSIX zone when Intl has no timeZone
    posted.length = 0;
    const opts = jest.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "" } as Intl.ResolvedDateTimeFormatOptions);
    const off = jest.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-180);
    try { await refreshLinks(store.db, { now: NOW, force: true }); } finally { opts.mockRestore(); off.mockRestore(); }
    expect(posted[0].tz).toBe("UTC-03:00");

    // Refusals & Leave
    expect(await joinLink(store.db, "ABCDEF")).toEqual({ ok: false, error: "invalid_code" });
    expect(await sendLinkCheer(store.db, SERVER_LINK.id, "wave", TODAY)).toEqual({ ok: false, error: "already_sent" });
    expect(await leaveLink(store.db, SERVER_LINK.id, { userId: "user-a", child: false })).toEqual({ ok: true });
    expect([((await readLinkCache(store.db))?.links), backgroundIntervalMinutes(0)]).toEqual([[], 1440]);
    currentLinks = [SERVER_LINK];

    // Offline keeps last pull, sign-out clears it, links_enabled=false disables it
    await refreshLinks(store.db, { now: NOW, force: true });
    mockRpc.mockImplementation(async (fn: string) => { if (fn === "links_enabled") return true; throw offline; });
    expect((await refreshLinks(store.db, { now: new Date(NOW.getTime() + 3_600_000), force: true }))?.links).toHaveLength(1);
    resetLinksFlagForTests();
    mockRpc.mockRejectedValue(offline);
    expect((await refreshLinks(store.db, { now: new Date(NOW.getTime() + 7_200_000), force: true }))?.links).toHaveLength(1);
    expect((await readLinkCache(store.db))?.links).toHaveLength(1);

    resetLinksFlagForTests();
    server({ links_enabled: () => true });
    mockAuth.user = null;
    expect(await joinLink(store.db, "ABCDEF")).toEqual({ ok: false, error: "signed_out" });
    expect([await refreshLinks(store.db, { now: NOW, force: true }), await readLinkCache(store.db)]).toEqual([null, null]);

    resetLinksFlagForTests();
    mockRpc.mockClear();
    mockAuth.user = { id: "user-a" };
    server({ links_enabled: () => false });
    expect([await linksEnabled(), await refreshLinks(store.db, { now: NOW, force: true }), mockRpc.mock.calls.map((c) => c[0])]).toEqual([false, null, ["links_enabled"]]);
    resetLinksFlagForTests();
    mockRpc.mockRejectedValue(new Error("Could not find the function public.links_enabled"));
    expect(await linksEnabled()).toBe(false);
  });

  it("restore/sync/auth gates, concurrent in-flight pulls, and child device token redeem/unknown_device", async () => {
    const posted: unknown[] = [];
    server({ links_enabled: () => true, link_post_days: (a) => { posted.push(a); return { ok: true, written: 30 }; }, link_view: () => ({ ok: true, links: [SERVER_LINK] }) });

    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(RESTORE_KEY("user-a"));
    expect((await refreshLinks(store.db, { now: NOW }))?.links).toHaveLength(1);
    expect(posted).toHaveLength(0);
    saveStr(RESTORE_KEY("user-a"), "true");
    saveStr("device_sync_restore_pause_user-a", JSON.stringify({ version: 1, state: "pending_consent", updated_at: NOW.toISOString() }));
    await refreshLinks(store.db, { now: NOW });
    expect(posted).toHaveLength(0);
    store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run("device_sync_restore_pause_user-a");
    saveStr("last_pull_at", "2026-11-20T08:00:00.000Z");
    await refreshLinks(store.db, { now: NOW });
    expect(posted).toHaveLength(0);
    saveStr("last_pull_at", new Date(NOW.getTime() + 30_000).toISOString());
    await refreshLinks(store.db, { now: new Date(NOW.getTime() + 60_000) });
    expect(posted).toHaveLength(1);

    // Pull before auth store has user, then after sync
    resetLinkPullForTests();
    posted.length = 0;
    saveStr("last_pull_at", "2026-11-20T08:00:00.000Z");
    mockAuth.user = null;
    await refreshLinks(store.db, { now: NOW, force: true });
    mockAuth.user = { id: "user-a" };
    await refreshLinks(store.db, { now: new Date(NOW.getTime() + 10_000), force: true });
    expect(posted).toHaveLength(0);
    saveStr("last_pull_at", new Date(NOW.getTime() + 20_000).toISOString());
    await refreshLinks(store.db, { now: new Date(NOW.getTime() + 30_000) });
    expect(posted).toHaveLength(1);

    // Concurrent pull during non-posting startup pull re-runs to post; concurrent posting pulls dedupe
    resetLinkPullForTests();
    posted.length = 0;
    let releaseView: () => void = () => undefined;
    let viewAsked: () => void = () => undefined;
    const viewHeld = new Promise<void>((res) => (viewAsked = res));
    let views = 0;
    server({
      links_enabled: () => true,
      link_post_days: (a) => { posted.push(a); return { ok: true, written: 30 }; },
      link_view: () => { views += 1; if (views > 1) return { ok: true, links: [SERVER_LINK] }; viewAsked(); return new Promise((res) => (releaseView = () => res({ ok: true, links: [SERVER_LINK] }))); },
    });
    saveStr("last_pull_at", "2026-11-20T08:00:00.000Z");
    const startup = refreshLinks(store.db, { now: NOW, force: true });
    await viewHeld;
    saveStr("last_pull_at", new Date(NOW.getTime() + 5_000).toISOString());
    const afterSync = refreshLinks(store.db, { now: new Date(NOW.getTime() + 10_000) });
    releaseView();
    await startup;
    expect([(await afterSync)?.links.length, posted.length]).toEqual([1, 1]);
    mockRpc.mockClear();
    await Promise.all([refreshLinks(store.db, { now: new Date(NOW.getTime() + 3_600_000), force: true }), refreshLinks(store.db, { now: new Date(NOW.getTime() + 3_600_000), force: true })]);
    expect(mockRpc.mock.calls.filter((c) => c[0] === "link_post_days")).toHaveLength(1);

    // Child device token redeem & unknown_device wipe
    resetLinksFlagForTests();
    resetLinkPullForTests();
    mockRpc.mockReset();
    mockProfile = "child";
    mockAuth.user = null;
    server({ links_enabled: () => true });
    const token = "T".repeat(43);
    mockInvoke.mockImplementation(async (fn: string, { body }: { body: Record<string, unknown> }) => {
      if (fn === "link-redeem") return { data: { ok: true, link_id: SERVER_LINK.id, token }, error: null };
      if (body.action === "post") return { data: { ok: true, written: 30 }, error: null };
      if (body.action === "pull") {
        expect(body.token).toBe(token);
        return { data: { ok: true, links: [{ id: SERVER_LINK.id, kind: "parent", role: "child", name: "Ahmad", cheers_in: [], created_at: SERVER_LINK.created_at }] }, error: null };
      }
      throw new Error(`unexpected ${fn}`);
    });
    expect(await redeemParentCode(store.db, "K7Q2MXAB")).toEqual({ ok: true });
    expect((store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(LINK_TOKEN_KEY) as { value: string }).value).toBe(token);
    expect((await readLinkCache(store.db))?.mode).toBe("device");
    const postCall = mockInvoke.mock.calls.find((c) => (c[1] as { body: { action?: string } }).body.action === "post")!;
    expect([(postCall[1] as { body: { streak: number } }).body.streak, mockRpc.mock.calls.map((c) => c[0])]).toEqual([4, ["links_enabled"]]);

    mockInvoke.mockResolvedValue({ data: { ok: false, error: "unknown_device" }, error: null });
    expect([await refreshLinks(store.db, { now: NOW, force: true }), await readLinkCache(store.db)]).toEqual([null, null]);
  });
});

describe("link Edge Functions & Caddy routes (WP-21)", () => {
  type Handler = (request: Request) => Promise<Response>;
  type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
  const sha256 = (v: string) => crypto.createHash("sha256").update(v, "utf8").digest("hex");
  const TOKEN = "A".repeat(43);

  function startFn(name: "link-redeem" | "link-days", answer: (rpc: string, body: Record<string, unknown>) => unknown) {
    const script = ts.transpileModule(readSource(`supabase/functions/${name}/index.ts`), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    let handler: Handler | null = null;
    const sent: Sent[] = [];
    const env: Record<string, string> = { SUPABASE_URL: "https://api.example.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic-service-key" };
    vm.runInNewContext(script, {
      Deno: { serve: (next: Handler) => void (handler = next), env: { get: (k: string) => env[k] } },
      AbortSignal, crypto: crypto.webcrypto, TextEncoder, Uint8Array, String, Array, Object, Number, JSON, Set, Response, btoa,
      fetch: async (url: string, init: { headers: Record<string, string>; body: string }) => {
        const body = JSON.parse(init.body) as Record<string, unknown>;
        sent.push({ url, headers: init.headers, body });
        const reply = answer(url.split("/rpc/")[1] ?? "", body);
        return reply instanceof Response ? reply : Response.json(reply);
      },
    });
    return {
      sent,
      call: async (body: unknown, method = "POST") => {
        const res = await handler!({ method, json: async () => body } as unknown as Request);
        return { status: res.status, body: res.status === 204 ? null : await res.json() };
      },
      callRaw: async (raw: string) => {
        const res = await handler!({ method: "POST", text: async () => raw } as unknown as Request);
        return { status: res.status, headers: res.headers, body: res.status === 204 ? null : await res.json() };
      },
    };
  }

  it("link-redeem, link-days, error mapping, and Caddy gateway routes", async () => {
    const redeem = startFn("link-redeem", () => ({ ok: true, link_id: "11111111-1111-4111-8111-111111111111" }));
    const r1 = await redeem.call({ code: "k7q2-mxab" });
    expect([r1.status, r1.body.ok, Buffer.from(r1.body.token, "base64url").length]).toEqual([200, true, 32]);
    const rRaw = await redeem.callRaw(JSON.stringify({ code: "k7q2-mxab" }));
    expect(rRaw.headers.get("Cache-Control")).toBe("no-store");
    expect((await redeem.callRaw("x".repeat(9_000))).status).toBe(413);
    expect((await redeem.call(null)).status).toBe(400);
    expect(r1.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(redeem.sent[0]).toMatchObject({ url: "https://api.example.invalid/rest/v1/rpc/link_child_redeem", headers: { Authorization: "Bearer synthetic-service-key" }, body: { code_hash: sha256("K7Q2MXAB"), token_hash: sha256(r1.body.token) } });
    expect(JSON.stringify(redeem.sent[0].body)).not.toContain(r1.body.token);

    const reuse = startFn("link-redeem", () => ({ ok: true, link_id: "11111111-1111-4111-8111-111111111111" }));
    expect((await reuse.call({ code: "K7Q2MXAB", token: TOKEN })).body).toEqual({ ok: true, link_id: "11111111-1111-4111-8111-111111111111" });
    expect(reuse.sent[0].body.token_hash).toBe(sha256(TOKEN));

    for (const bad of [{ code: "SHORT" }, { code: "K7Q2MXAB", token: "not a token" }, { code: 12345678 }]) {
      const fn = startFn("link-redeem", () => ({ ok: true }));
      expect([(await fn.call(bad)).status, fn.sent.length]).toEqual([400, 0]);
    }
    for (const [error, status] of [["invalid_code", 404], ["link_limit", 409], ["disabled", 503]] as const) {
      expect(await startFn("link-redeem", () => ({ ok: false, error })).call({ code: "K7Q2MXAB" })).toEqual({ status, body: { ok: false, error } });
    }
    const up = startFn("link-redeem", () => new Response("nope", { status: 500 }));
    expect([(await up.call({ code: "K7Q2MXAB" })).body, (await up.call(null, "GET")).status, (await up.call(null, "OPTIONS")).status]).toEqual([{ ok: false, error: "upstream" }, 405, 204]);

    const daysFn = startFn("link-days", () => ({ ok: true, written: 2 }));
    const postRep = await daysFn.call({ action: "post", token: TOKEN, days: [{ local_date: "2026-12-03", state: "kept", final: true }, { local_date: "2026-12-04", state: "open", final: false, recited: true }], tz: "Europe/Berlin", streak: 9 });
    expect(postRep).toEqual({ status: 200, body: { ok: true, written: 2 } });
    expect(daysFn.sent[0].url).toMatch(/\/rpc\/link_child_post$/);
    expect(daysFn.sent[0].body).toEqual({ token_hash: sha256(TOKEN), day_rows: [{ local_date: "2026-12-03", state: "kept", final: true, recited: false }, { local_date: "2026-12-04", state: "open", final: false, recited: true }], tz: "Europe/Berlin", streak: 9 });
    expect(JSON.stringify(daysFn.sent[0].body)).not.toContain(TOKEN);

    for (const [action, extra, rpc, args] of [
      ["pull", {}, "link_child_pull", {}],
      ["teacher_invite", {}, "link_child_teacher_invite", {}],
      ["leave", { link_id: "22222222-2222-4222-8222-222222222222" }, "link_child_leave", { target_link: "22222222-2222-4222-8222-222222222222" }],
    ] as const) {
      const fn = startFn("link-days", () => ({ ok: true, links: [] }));
      expect((await fn.call({ action, token: TOKEN, ...extra })).status).toBe(200);
      expect(fn.sent[0].url).toMatch(new RegExp(`/rpc/${rpc}$`));
      expect(fn.sent[0].body).toEqual({ token_hash: sha256(TOKEN), ...args });
    }
    for (const bad of [
      { action: "pull", token: "short" }, { action: "drop_tables", token: TOKEN },
      { action: "post", token: TOKEN, days: [{ local_date: "2026-12-04", state: "excused" }], tz: "UTC" },
      { action: "post", token: TOKEN, days: Array.from({ length: 63 }, () => ({ local_date: "2026-12-04", state: "kept" })), tz: "UTC" },
      { action: "post", token: TOKEN, days: [], tz: "UTC", streak: -1 }, { action: "leave", token: TOKEN, link_id: "1; DROP" },
      { action: "post", token: TOKEN, days: [], tz: "UTC", streak: 1_000_000 },
      { action: "post", token: TOKEN, days: [], tz: "Europe/Berlin\nInjected" },
      null,
    ]) {
      const fn = startFn("link-days", () => ({ ok: true }));
      expect([(await fn.call(bad)).status, fn.sent.length]).toEqual([400, 0]);
    }
    expect((await daysFn.callRaw("x".repeat(40_000))).status).toBe(413);
    expect(await startFn("link-days", () => ({ ok: false, error: "unknown_device" })).call({ action: "pull", token: TOKEN })).toEqual({ status: 404, body: { ok: false, error: "unknown_device" } });
    expect(await startFn("link-days", () => ({ ok: false, error: "toString" })).call({ action: "pull", token: TOKEN })).toEqual({ status: 502, body: { ok: false, error: "upstream" } });

    const clientApi = readSource("deploy/hetzner/Caddyfile").split("\n").find((l) => l.trim().startsWith("@client_api path ")) ?? "";
    const routes = clientApi.trim().split(/\s+/).slice(2);
    expect(routes).toEqual(expect.arrayContaining(["/functions/v1/link-redeem", "/functions/v1/link-days"]));
    expect(routes.filter((r) => r.startsWith("/functions/"))).toEqual([
      "/functions/v1/qf-content", "/functions/v1/link-redeem", "/functions/v1/link-days",
      "/functions/v1/summary", "/functions/v1/study-daily", "/functions/v1/web-push-subscribe",
    ]);
  });
});
