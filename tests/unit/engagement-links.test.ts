import { addDays, type LocalDate } from "@/lib/habit/dates";
import type { Weekday } from "@/lib/habit/rest-days";
import type { DayStatus, HabitDay } from "@/lib/habit/types";
import {
  buddiesKeptToday,
  cheerChoices,
  cheeredToday,
  cheersToday,
  linkDayRows,
  linkOffers,
  linksFor,
  linkZoneName,
  parseAccountLinks,
  parseDeviceLinks,
  plannerCheer,
  togetherForBuddy,
  togetherMilestoneKey,
  togetherMilestones,
  type LinkCache,
  type LinkView,
} from "@/lib/engagement/links";
import {
  LINK_CACHE_KEY,
  LINK_CHEERS_OFF_KEY,
  LINK_CUES_KEY,
  LINK_MILESTONES_SEEN_KEY,
  markTogetherMilestone,
  readLinkSurfaces,
  recordCheerSlot,
} from "@/lib/engagement/links-read";
import { isSyncableUserSetting } from "@/lib/database/user-settings";
import { linkReadFacts } from "@/lib/engagement/lifecycle";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * Engagement spec v4, 6.9, 3.17, D-51 and D-52 on the device: what this device posts, what it shows
 * and to whom. The server's side (RLS, tokens, link_together) is supabase/tests/links.test.sql.
 */
const TODAY: LocalDate = "2026-12-04";
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function link(overrides: Partial<LinkView> = {}): LinkView {
  return {
    id: ID(1),
    kind: "buddy",
    role: "buddy",
    name: "Maryam",
    child: false,
    otherKeptToday: true,
    recitedToday: null,
    together: { days: 12, through: addDays(TODAY, -1), onHold: false },
    otherStreak: null,
    shareKept: true,
    shareTogether: true,
    cheersIn: [],
    cheersSent: [],
    createdAt: "2026-11-01T10:00:00.000Z",
    ...overrides,
  };
}

const days = (entries: Record<LocalDate, DayStatus>): HabitDay[] =>
  Object.entries(entries).map(([localDate, status]) => ({ localDate, status, fullMet: false }));

describe("the day rows this device posts (D-52)", () => {
  const base = { today: TODAY, pause: null, rest: null, makeUpPending: false, recitedToday: false };
  const rowOn = (rows: ReturnType<typeof linkDayRows>, date: LocalDate) => rows.find((row) => row.local_date === date)!;

  it("posts 30 dates through today, keyed by this device's own local dates", () => {
    const rows = linkDayRows({ ...base, days: [] });
    expect(rows).toHaveLength(30);
    expect(rows[0].local_date).toBe(addDays(TODAY, -29));
    expect(rows[29].local_date).toBe(TODAY);
  });

  it("says kept for any covered day, so the other side never learns why", () => {
    const rows = linkDayRows({
      ...base,
      days: days({
        [addDays(TODAY, -6)]: "done",
        [addDays(TODAY, -5)]: "made_up",
        [addDays(TODAY, -4)]: "grace",
        [addDays(TODAY, -3)]: "excused",
        [addDays(TODAY, -2)]: "earned_back",
      }),
    });
    for (let offset = -6; offset <= -2; offset += 1) expect(rowOn(rows, addDays(TODAY, offset)).state).toBe("kept");
    expect(rowOn(rows, addDays(TODAY, -1)).state).toBe("open");
  });

  it("holds the dates inside a pause, and counts a rest weekday as kept", () => {
    const restDate = addDays(TODAY, -3);
    const weekday = new Date(`${restDate}T12:00:00Z`).getUTCDay() as Weekday;
    const rows = linkDayRows({
      ...base,
      days: days({ [addDays(TODAY, -8)]: "paused", [restDate]: "paused" }),
      pause: { start: addDays(TODAY, -9), end: addDays(TODAY, -7) },
      rest: { from: addDays(TODAY, -60), weekdays: [weekday], previous: null },
    });
    expect(rowOn(rows, addDays(TODAY, -9)).state).toBe("held");
    expect(rowOn(rows, addDays(TODAY, -8)).state).toBe("held");
    expect(rowOn(rows, restDate).state).toBe("kept");
  });

  it("marks a date final once it can no longer change by itself; today never", () => {
    const rows = linkDayRows({ ...base, days: [], makeUpPending: true });
    expect(rowOn(rows, addDays(TODAY, -2)).final).toBe(true);
    expect(rowOn(rows, addDays(TODAY, -1)).final).toBe(false);
    expect(rowOn(rows, TODAY).final).toBe(false);
    const closed = linkDayRows({ ...base, days: [], makeUpPending: false });
    expect(rowOn(closed, addDays(TODAY, -1))).toMatchObject({ state: "open", final: true });
  });

  it("rewrites an earned-back date as kept on the next post, which brings a held figure back", () => {
    const missed = addDays(TODAY, -3);
    const before = linkDayRows({ ...base, days: days({ [addDays(TODAY, -4)]: "done" }) });
    expect(rowOn(before, missed)).toMatchObject({ state: "open", final: true });
    const after = linkDayRows({ ...base, days: days({ [addDays(TODAY, -4)]: "done", [missed]: "earned_back" }) });
    expect(rowOn(after, missed)).toMatchObject({ state: "kept", final: true });
  });

  it("says kept today only for a recited day: an excused or rest day reads as nothing yet", () => {
    expect(rowOn(linkDayRows({ ...base, days: days({ [TODAY]: "done" }) }), TODAY).state).toBe("kept");
    expect(rowOn(linkDayRows({ ...base, days: days({ [TODAY]: "excused" }) }), TODAY).state).toBe("open");
    expect(rowOn(linkDayRows({ ...base, days: days({ [TODAY]: "grace" }) }), TODAY).state).toBe("open");
  });

  it("marks today's listener entry for a teacher, and no other date", () => {
    const rows = linkDayRows({ ...base, days: days({ [TODAY]: "done" }), recitedToday: true });
    expect(rows.filter((row) => row.recited).map((row) => row.local_date)).toEqual([TODAY]);
  });
});

describe("what the server sends is checked", () => {
  it("parses link_view and refuses a payload that does not fit", () => {
    const parsed = parseAccountLinks({
      ok: true,
      links: [
        {
          id: ID(1),
          kind: "buddy",
          role: "buddy",
          name: "Maryam",
          child: false,
          other_kept_today: true,
          recited_today: null,
          together: { days: 3, through: "2026-12-03", on_hold: false },
          other_streak: null,
          share_kept: true,
          share_together: true,
          cheers_in: [{ kind: "wave", local_date: TODAY, at: "2026-12-04T09:00:00Z" }],
          cheers_sent: [],
          created_at: "2026-11-01T10:00:00Z",
        },
      ],
    });
    expect(parsed?.[0]).toMatchObject({
      otherKeptToday: true,
      together: { days: 3, onHold: false },
      cheersIn: [{ kind: "wave" }],
    });
    expect(parseAccountLinks({ ok: true, links: [{ id: "not-a-uuid" }] })).toBeNull();
    expect(parseAccountLinks({ ok: false, error: "disabled" })).toBeNull();
  });

  it("never tells a learner whether the teacher kept their own day, whatever the server sends", () => {
    const parsed = parseAccountLinks({
      ok: true,
      links: [
        {
          id: ID(3),
          kind: "teacher",
          role: "learner",
          name: "Ustadha Huda",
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
        },
      ],
    });
    expect(parsed?.[0].otherKeptToday).toBeNull();
  });

  it("parses a child device's pull, which carries only names and cheers", () => {
    const parsed = parseDeviceLinks({
      ok: true,
      links: [
        { id: ID(2), kind: "parent", role: "child", name: "Ahmad", cheers_in: [], created_at: "2026-11-01T10:00:00Z" },
      ],
    });
    expect(parsed?.[0]).toMatchObject({ kind: "parent", role: "child", otherKeptToday: null, together: null });
  });
});

describe("who sees which links (P-14, cross-account isolation)", () => {
  const account: LinkCache = {
    mode: "account",
    userId: "user-a",
    fetchedAt: `${TODAY}T08:00:00.000Z`,
    links: [link(), link({ id: ID(2), kind: "teacher", role: "learner" })],
  };
  const device: LinkCache = {
    mode: "device",
    userId: null,
    fetchedAt: `${TODAY}T08:00:00.000Z`,
    links: [link({ kind: "parent", role: "child" })],
  };

  it("shows an account's pull to that account only", () => {
    expect(linksFor(account, { userId: "user-a", child: false })).toHaveLength(2);
    expect(linksFor(account, { userId: "user-b", child: false })).toEqual([]);
    expect(linksFor(account, { userId: null, child: false })).toEqual([]);
  });

  it("never shows a child profile a buddy, and a token's links only to a child profile", () => {
    expect(linksFor(account, { userId: "user-a", child: true }).map((item) => item.kind)).toEqual(["teacher"]);
    expect(linksFor(device, { userId: null, child: true })).toHaveLength(1);
    expect(linksFor(device, { userId: "user-a", child: false })).toEqual([]);
  });

  it("offers a child device the parent code, then the child's teacher, and never a buddy", () => {
    expect(linkOffers({ links: [], child: true, signedIn: false })).toEqual({
      buddy: false,
      teacher: false,
      childDevice: false,
      parentCode: true,
      childTeacher: false,
    });
    expect(linkOffers({ links: device.links, child: true, signedIn: false })).toMatchObject({
      parentCode: false,
      childTeacher: true,
    });
  });

  it("offers an adult up to 3 buddies and one teacher, and nothing without an account", () => {
    const three = [link({ id: ID(1) }), link({ id: ID(2) }), link({ id: ID(3) })];
    expect(linkOffers({ links: three, child: false, signedIn: true })).toMatchObject({
      buddy: false,
      teacher: true,
      childDevice: true,
    });
    expect(linkOffers({ links: [], child: false, signedIn: false })).toMatchObject({
      buddy: false,
      teacher: false,
      childDevice: false,
    });
  });
});

describe("cheers (3.17, 8.2.17)", () => {
  const dateOf = (at: Date) => at.toISOString().slice(0, 10);

  it("keeps the cheers that arrived on the receiver's today, oldest first", () => {
    const links = [
      link({
        cheersIn: [
          { kind: "cheer", localDate: TODAY, at: `${TODAY}T15:00:00.000Z` },
          { kind: "wave", localDate: addDays(TODAY, -1), at: `${addDays(TODAY, -1)}T22:00:00.000Z` },
        ],
      }),
      link({
        id: ID(2),
        kind: "teacher",
        role: "learner",
        name: "Ustadha Huda",
        cheersIn: [{ kind: "heard", localDate: TODAY, at: `${TODAY}T09:00:00.000Z` }],
      }),
    ];
    const cheers = cheersToday(links, { today: TODAY, dateOf });
    expect(cheers.map((cheer) => [cheer.kind, cheer.from])).toEqual([
      ["heard", "Ustadha Huda"],
      ["cheer", "Maryam"],
    ]);
    // "Heard you today" shows on Home only, so the reminder carries the buddy's cheer.
    expect(plannerCheer(cheers)).toEqual({ kind: "cheer", from: "Maryam", key: `${ID(1)}|${TODAY}T15:00:00.000Z`, until: null });
    expect(plannerCheer(cheers.filter((cheer) => cheer.kind === "heard"))).toBeNull();
  });

  it("offers each side its presets, and 'My day's kept. Yours?' only once the sender kept today", () => {
    expect(cheerChoices(link(), false)).toEqual(["wave", "cheer"]);
    expect(cheerChoices(link(), true)).toEqual(["wave", "together", "cheer"]);
    expect(cheerChoices(link({ kind: "teacher", role: "teacher" }), true)).toEqual(["cheer", "heard"]);
    expect(cheerChoices(link({ kind: "parent", role: "parent" }), true)).toEqual(["cheer"]);
    // A learner or a child never cheers a teacher or a parent.
    expect(cheerChoices(link({ kind: "teacher", role: "learner" }), true)).toEqual([]);
    expect(cheerChoices(link({ kind: "parent", role: "child" }), true)).toEqual([]);
  });

  it("allows one cheer a day per side", () => {
    expect(cheeredToday(link({ cheersSent: [TODAY] }), TODAY)).toBe(true);
    expect(cheeredToday(link({ cheersSent: [addDays(TODAY, -1)] }), TODAY)).toBe(false);
  });
});

describe("the buddy evening input (D-51)", () => {
  it("names a buddy who shares and kept today, with the cue on", () => {
    expect(buddiesKeptToday([link()], new Set())).toEqual(["Maryam"]);
    expect(buddiesKeptToday([link()], new Set([ID(1)]))).toEqual([]);
    expect(buddiesKeptToday([link({ otherKeptToday: null })], new Set())).toEqual([]);
    expect(buddiesKeptToday([link({ kind: "teacher", role: "learner" })], new Set())).toEqual([]);
  });

  it("gives the days kept together only while shown and not on hold", () => {
    expect(togetherForBuddy([link()], "Maryam")).toBe(12);
    expect(togetherForBuddy([link({ together: null })], "Maryam")).toBeNull();
    expect(togetherForBuddy([link({ together: { days: 12, through: TODAY, onHold: true } })], "Maryam")).toBeNull();
  });
});

describe("the shared milestone of days kept together (GR1-06)", () => {
  const at = (days: number, extra: Partial<LinkView["together"] & object> = {}) =>
    link({ together: { days, through: addDays(TODAY, -1), onHold: false, ...extra } });
  const none = new Map<string, LocalDate>();

  it("names 7, 30 and 100 within a week past each, never on hold, without a name or with the figure hidden", () => {
    expect(togetherMilestones([at(6)], none, TODAY)).toEqual([]);
    expect(togetherMilestones([at(7)], none, TODAY)).toEqual([
      { linkId: ID(1), name: "Maryam", days: 7, key: togetherMilestoneKey(ID(1), 7) },
    ]);
    expect(togetherMilestones([at(13)], none, TODAY).map((m) => m.days)).toEqual([7]);
    expect(togetherMilestones([at(14)], none, TODAY)).toEqual([]);
    expect(togetherMilestones([at(31)], none, TODAY).map((m) => m.days)).toEqual([30]);
    expect(togetherMilestones([at(100)], none, TODAY).map((m) => m.days)).toEqual([100]);
    expect(togetherMilestones([at(7, { onHold: true })], none, TODAY)).toEqual([]);
    expect(togetherMilestones([link({ together: null })], none, TODAY)).toEqual([]);
    expect(togetherMilestones([link({ kind: "teacher", role: "learner", together: { days: 7, through: TODAY, onHold: false } })], none, TODAY)).toEqual([]);
    expect(togetherMilestoneKey(ID(1), 7)).toBe(`habit_celebrated_link${ID(1)}_7`);
  });

  it("shows once: all day on the date it first showed, then never again on this account", () => {
    const key = togetherMilestoneKey(ID(1), 30);
    expect(togetherMilestones([at(30)], new Map([[key, TODAY]]), TODAY)).toHaveLength(1);
    expect(togetherMilestones([at(31)], new Map([[key, addDays(TODAY, -1)]]), TODAY)).toEqual([]);
  });
});

describe("the stored pull, read offline (P-01)", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
  });
  afterEach(async () => {
    await store.close();
  });

  const save = (key: string, value: unknown) =>
    store.sql
      .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
      .run(key, JSON.stringify(value), "2026-12-04T08:00:00.000Z");
  const now = new Date(`${TODAY}T18:00:00.000Z`);
  const dateOf = (at: Date) => at.toISOString().slice(0, 10);
  const cache = (fetchedAt: string, links: LinkView[] = [link()]): LinkCache => ({
    mode: "account",
    userId: "user-a",
    fetchedAt,
    links,
  });

  it("shows nothing without a pull", async () => {
    const surfaces = await readLinkSurfaces(store.db, {
      child: false,
      keptToday: false,
      now,
      dateOf,
      userId: "user-a",
    });
    expect(surfaces.links).toEqual([]);
    expect(surfaces.buddy).toBeNull();
  });

  it("feeds Home's buddy row and the evening from a pull made today", async () => {
    save(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`));
    const surfaces = await readLinkSurfaces(store.db, {
      child: false,
      keptToday: false,
      now,
      dateOf,
      userId: "user-a",
    });
    expect(surfaces.homeBuddies).toEqual(["Maryam"]);
    expect(surfaces.buddy).toEqual({ name: "Maryam", togetherDays: 12 });
    expect(surfaces.stale).toBe(false);
  });

  it("passes a together milestone to Home until the account records it on an earlier date, and holds it while away", async () => {
    save(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`, [link({ together: { days: 30, through: TODAY, onHold: false } })]));
    const read = (hold = false) => readLinkSurfaces(store.db, { child: false, keptToday: false, now, dateOf, userId: "user-a", hold });
    expect((await read()).togetherMilestones.map((m) => m.days)).toEqual([30]);
    expect((await read(true)).togetherMilestones).toEqual([]);
    const record = (iso: string) =>
      store.sql
        .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
        .run(togetherMilestoneKey(ID(1), 30), iso, iso);
    record(`${TODAY}T17:00:00.000Z`);
    expect((await read()).togetherMilestones).toHaveLength(1);
    record(`${addDays(TODAY, -1)}T17:00:00.000Z`);
    expect((await read()).togetherMilestones).toEqual([]);
  });

  it("keeps this device's first date when another device records the same milestone a day later (GR1-06)", async () => {
    const links = [link({ together: { days: 7, through: TODAY, onHold: false } })];
    const key = togetherMilestoneKey(ID(1), 7);
    // Day 1: this device shows the milestone and records it.
    save(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`, links));
    expect((await readLinkSurfaces(store.db, { child: false, keptToday: false, now, dateOf, userId: "user-a" })).togetherMilestones).toHaveLength(1);
    await markTogetherMilestone(store.db, key, { now, dateOf });
    // Day 2: a tablet that had not pulled the key records it then, and keep-newer sync brings its value here.
    const tomorrow = addDays(TODAY, 1);
    const later = `${tomorrow}T09:00:00.000Z`;
    store.sql
      .prepare("INSERT OR REPLACE INTO user_settings (key, value, updated_at, deleted_at) VALUES (?, ?, ?, NULL)")
      .run(key, later, later);
    save(LINK_CACHE_KEY, cache(`${tomorrow}T16:00:00.000Z`, [link({ together: { days: 8, through: tomorrow, onHold: false } })]));
    const next = await readLinkSurfaces(store.db, {
      child: false,
      keptToday: false,
      now: new Date(`${tomorrow}T18:00:00.000Z`),
      dateOf,
      userId: "user-a",
    });
    expect(next.togetherMilestones).toEqual([]);
    expect(isSyncableUserSetting(LINK_MILESTONES_SEEN_KEY)).toBe(false);
  });

  it("drops the evening cue once this day is kept, and honors the per-link switch", async () => {
    save(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`));
    expect(
      (await readLinkSurfaces(store.db, { child: false, keptToday: true, now, dateOf, userId: "user-a" })).buddy,
    ).toBeNull();
    save(LINK_CUES_KEY, [ID(1)]);
    const off = await readLinkSurfaces(store.db, { child: false, keptToday: false, now, dateOf, userId: "user-a" });
    expect(off.buddy).toBeNull();
    // The row on Home still shows: the switch is about the reminder.
    expect(off.homeBuddies).toEqual(["Maryam"]);
  });

  it("says nothing about today from yesterday's pull, and marks a pull older than 4 hours as not synced", async () => {
    save(LINK_CACHE_KEY, cache(`${addDays(TODAY, -1)}T20:00:00.000Z`));
    const surfaces = await readLinkSurfaces(store.db, {
      child: false,
      keptToday: false,
      now,
      dateOf,
      userId: "user-a",
    });
    expect(surfaces.homeBuddies).toEqual([]);
    expect(surfaces.buddy).toBeNull();
    expect(surfaces.stale).toBe(true);
  });

  it("keeps Home's cheers after the day is kept, but adds none to a reminder", async () => {
    save(
      LINK_CACHE_KEY,
      cache(`${TODAY}T16:00:00.000Z`, [
        link({ cheersIn: [{ kind: "wave", localDate: TODAY, at: `${TODAY}T15:00:00.000Z` }] }),
      ]),
    );
    const open = await readLinkSurfaces(store.db, { child: false, keptToday: false, now, dateOf, userId: "user-a" });
    expect(open.plannerCheer).toEqual({
      kind: "wave",
      from: "Maryam",
      key: `${ID(1)}|${TODAY}T15:00:00.000Z`,
      until: "2026-12-07T15:00:00.000Z",
    });
    const kept = await readLinkSurfaces(store.db, { child: false, keptToday: true, now, dateOf, userId: "user-a" });
    expect(kept.cheers).toHaveLength(1);
    expect(kept.plannerCheer).toBeNull();
  });

  it("announces a cheer on one reminder: once that reminder's time passes, a replan leaves it out", async () => {
    const waveAt = `${TODAY}T08:00:00.000Z`;
    save(
      LINK_CACHE_KEY,
      cache(`${TODAY}T08:30:00.000Z`, [link({ cheersIn: [{ kind: "wave", localDate: TODAY, at: waveAt }] })]),
    );
    const read = (at: string) =>
      readLinkSurfaces(store.db, { child: false, keptToday: false, now: new Date(at), dateOf, userId: "user-a" });
    const morning = await read(`${TODAY}T09:00:00.000Z`);
    expect(morning.plannerCheer?.kind).toBe("wave");
    // The 10:00 reminder carries it. A replan at 09:30 may still move it.
    await recordCheerSlot(
      store.db,
      morning.plannerCheer!.key,
      new Date(`${TODAY}T10:00:00.000Z`),
      new Date(`${TODAY}T09:00:00.000Z`),
    );
    expect((await read(`${TODAY}T09:30:00.000Z`)).plannerCheer?.kind).toBe("wave");
    // After 10:00 the 14:00 replan puts no cheer on the evening reminder; Home still lists it.
    const afternoon = await read(`${TODAY}T14:00:00.000Z`);
    expect(afternoon.plannerCheer).toBeNull();
    expect(afternoon.cheers).toHaveLength(1);
    // A replan after the reminder fired never moves its time back to the future.
    await recordCheerSlot(
      store.db,
      morning.plannerCheer!.key,
      new Date(`${TODAY}T20:30:00.000Z`),
      new Date(`${TODAY}T14:00:00.000Z`),
    );
    expect((await read(`${TODAY}T14:05:00.000Z`)).plannerCheer).toBeNull();
    // A newer cheer still rides the next reminder.
    save(
      LINK_CACHE_KEY,
      cache(`${TODAY}T15:30:00.000Z`, [
        link({
          cheersIn: [
            { kind: "wave", localDate: TODAY, at: waveAt },
            { kind: "cheer", localDate: TODAY, at: `${TODAY}T15:00:00.000Z` },
          ],
        }),
      ]),
    );
    expect((await read(`${TODAY}T16:00:00.000Z`)).plannerCheer?.kind).toBe("cheer");
  });

  it("holds the buddy row, the buddy evening and the contingent cheer in a lapse or the return week (GR1-03)", async () => {
    save(
      LINK_CACHE_KEY,
      cache(`${TODAY}T16:00:00.000Z`, [
        link({
          cheersIn: [
            { kind: "wave", localDate: TODAY, at: `${TODAY}T09:00:00.000Z` },
            { kind: "together", localDate: TODAY, at: `${TODAY}T15:00:00.000Z` },
          ],
        }),
      ]),
    );
    const read = (hold: boolean) =>
      readLinkSurfaces(store.db, { child: false, keptToday: false, now, dateOf, userId: "user-a", hold });
    const open = await read(false);
    expect(open.homeBuddies).toEqual(["Maryam"]);
    expect(open.plannerCheer?.kind).toBe("together");
    const held = await read(true);
    expect(held.homeBuddies).toEqual([]);
    expect(held.buddy).toBeNull();
    // The wave asks nothing of the receiver, so it still comes, on Home and in the next reminder.
    expect(held.cheers.map((cheer) => cheer.kind)).toEqual(["wave"]);
    expect(held.plannerCheer?.kind).toBe("wave");
  });

  it("derives the hold from the days: a lapse of 2 or more and the 7 days after a return", () => {
    const run = (end: LocalDate, length: number): HabitDay[] =>
      Array.from({ length }, (_, i) => ({ localDate: addDays(end, -(length - 1 - i)), status: "done" as DayStatus, fullMet: false }));
    expect(linkReadFacts([], TODAY)).toEqual({ hold: false, lastKept: null });
    expect(linkReadFacts(run(addDays(TODAY, -1), 10), TODAY)).toEqual({ hold: false, lastKept: addDays(TODAY, -1) });
    expect(linkReadFacts(run(addDays(TODAY, -3), 10), TODAY).hold).toBe(true);
    // Back on TODAY - 2 after 9 days away: still the return week.
    const back = [...run(addDays(TODAY, -12), 5), ...run(addDays(TODAY, -2), 3)];
    expect(linkReadFacts(back, TODAY).hold).toBe(true);
    expect(linkReadFacts(back, addDays(TODAY, 4)).hold).toBe(true);
    const later = [...back, ...run(addDays(TODAY, 5), 6)];
    expect(linkReadFacts(later, addDays(TODAY, 5)).hold).toBe(false);
  });

  it("hides one person's cheers on Home and in reminders when their switch is off (GR1-03)", async () => {
    save(
      LINK_CACHE_KEY,
      cache(`${TODAY}T16:00:00.000Z`, [
        link({ cheersIn: [{ kind: "cheer", localDate: TODAY, at: `${TODAY}T15:00:00.000Z` }] }),
        link({ id: ID(2), name: "Huda", cheersIn: [{ kind: "wave", localDate: TODAY, at: `${TODAY}T14:00:00.000Z` }] }),
      ]),
    );
    save(LINK_CHEERS_OFF_KEY, [ID(1)]);
    const surfaces = await readLinkSurfaces(store.db, { child: false, keptToday: false, now, dateOf, userId: "user-a" });
    expect(surfaces.cheers.map((cheer) => cheer.from)).toEqual(["Huda"]);
    expect(surfaces.plannerCheer?.from).toBe("Huda");
    // "Kept today" is not a cheer; the row still names Maryam.
    expect(surfaces.homeBuddies).toContain("Maryam");
  });

  it("lets a wave reach a buddy who has been away for up to 3 days, once, and nothing else waits (GR1-03)", async () => {
    const waveAt = `${addDays(TODAY, -2)}T10:00:00.000Z`;
    save(
      LINK_CACHE_KEY,
      cache(`${TODAY}T16:00:00.000Z`, [
        link({
          cheersIn: [
            { kind: "wave", localDate: addDays(TODAY, -2), at: waveAt },
            { kind: "cheer", localDate: addDays(TODAY, -1), at: `${addDays(TODAY, -1)}T10:00:00.000Z` },
          ],
        }),
      ]),
    );
    const read = (lastKept: LocalDate | null, at = now) =>
      readLinkSurfaces(store.db, { child: false, keptToday: false, now: at, dateOf, userId: "user-a", lastKept });
    const away = await read(addDays(TODAY, -5));
    expect(away.cheers.map((cheer) => cheer.kind)).toEqual(["wave"]);
    expect(away.plannerCheer).toEqual({
      kind: "wave",
      from: "Maryam",
      key: `${ID(1)}|${waveAt}`,
      until: new Date(Date.parse(waveAt) + 3 * 86_400_000).toISOString(),
    });
    // Someone who kept a day after the wave came had it then.
    expect((await read(addDays(TODAY, -1))).cheers).toEqual([]);
    // Three days after it was sent, it is gone.
    expect((await read(null, new Date(Date.parse(waveAt) + 3 * 86_400_000 + 1))).cheers).toEqual([]);
    // Once a reminder carried it, it is not announced again.
    await recordCheerSlot(store.db, away.plannerCheer!.key, new Date(`${TODAY}T17:00:00.000Z`), new Date(`${TODAY}T16:30:00.000Z`));
    expect((await read(null)).plannerCheer).toBeNull();
  });

  it("never shows another account's pull on this device", async () => {
    save(LINK_CACHE_KEY, cache(`${TODAY}T16:00:00.000Z`));
    const other = await readLinkSurfaces(store.db, { child: false, keptToday: false, now, dateOf, userId: "user-b" });
    expect(other.links).toEqual([]);
  });
});

describe("the zone a link post names", () => {
  it("sends an IANA name as it is, and turns an offset into the POSIX form Postgres reads the same way", () => {
    expect(linkZoneName("Asia/Riyadh")).toBe("Asia/Riyadh");
    // Postgres reads "UTC+03:00" as three hours west of Greenwich; "UTC-03:00" is UTC+3.
    expect(linkZoneName("UTC+03:00")).toBe("UTC-03:00");
    expect(linkZoneName("UTC-05:30")).toBe("UTC+05:30");
  });
});
