import { z } from "zod";
import { addDays, datesBetween, type LocalDate } from "@/lib/habit/dates";
import { isRestDay, type RestWeekdays } from "@/lib/habit/rest-days";
import type { DayStatus, HabitDay, HabitPause } from "@/lib/habit/types";

/**
 * Engagement spec v4, 6.9, 3.17, D-20, D-51, D-52: links between a learner and up to 3 buddies, one
 * teacher and, for a child profile, one parent. This module is pure: it parses what the server
 * returns (which is never trusted), builds the day rows this device posts, and derives what Home, the
 * planner and the link screen show. lib/engagement/links-load.ts does the network and storage.
 *
 * A linked person sees only "Kept today" (when shared), "Recited to you today" for a teacher, the days
 * kept together (when both share them), a child's streak for its parent, and preset cheers. The day
 * rows say kept, held or open, so the other side can never tell an excused, rest or grace day from a
 * wird day.
 */

export const LINK_KINDS = ["buddy", "teacher", "parent"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
/** The caller's role on a link: a teacher's learner is "learner", a child device on its parent link "child". */
export type LinkRole = "buddy" | "teacher" | "learner" | "parent" | "child";
export const CHEER_KINDS = ["wave", "together", "cheer", "heard"] as const;
export type LinkCheerKind = (typeof CHEER_KINDS)[number];
/** 6.9: buddies cheer with three presets; a teacher sends a cheer or "Heard you today"; a parent a cheer. */
export const BUDDY_CHEERS: readonly LinkCheerKind[] = ["wave", "together", "cheer"];
export const TEACHER_CHEERS: readonly LinkCheerKind[] = ["cheer", "heard"];
export const PARENT_CHEERS: readonly LinkCheerKind[] = ["cheer"];
/** 6.9: at most 3 buddies. */
export const MAX_BUDDIES = 3;
/** Days this device posts each time: enough to rewrite a late earn-back or excuse, and to fill a short gap. */
export const LINK_POST_DAYS = 30;

const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const cheerSchema = z.object({ kind: z.enum(CHEER_KINDS), local_date: localDate, at: z.string() });
const togetherSchema = z
  .object({ days: z.number().int().min(0), through: localDate.nullable(), on_hold: z.boolean() })
  .nullable();
const accountLinkSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(LINK_KINDS),
  role: z.enum(["buddy", "teacher", "learner", "parent"]),
  name: z.string().nullable(),
  child: z.boolean(),
  other_kept_today: z.boolean().nullable(),
  recited_today: z.boolean().nullable(),
  together: togetherSchema,
  other_streak: z.number().int().min(0).nullable(),
  share_kept: z.boolean(),
  share_together: z.boolean(),
  cheers_in: z.array(cheerSchema),
  cheers_sent: z.array(localDate),
  created_at: z.string(),
});
const deviceLinkSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["teacher", "parent"]),
  role: z.enum(["learner", "child"]),
  name: z.string().nullable(),
  cheers_in: z.array(cheerSchema),
  created_at: z.string(),
});

export type LinkCheer = Readonly<{ kind: LinkCheerKind; localDate: LocalDate; at: string }>;
export type LinkTogether = Readonly<{ days: number; through: LocalDate | null; onHold: boolean }>;

export type LinkView = Readonly<{
  id: string;
  kind: LinkKind;
  role: LinkRole;
  /** The other person's name, or null for a child device, which has none. */
  name: string | null;
  /** The other side is a child device (no account). */
  child: boolean;
  /** The other side kept its own today, or null when it does not share "Kept today". */
  otherKeptToday: boolean | null;
  /** A teacher's view: the learner logged a listener entry naming this link today. */
  recitedToday: boolean | null;
  /** A buddy link's days kept together, or null when either side hides them. */
  together: LinkTogether | null;
  /** A parent's view of the child's streak. */
  otherStreak: number | null;
  shareKept: boolean;
  shareTogether: boolean;
  cheersIn: readonly LinkCheer[];
  /** The sender's local dates this device already cheered on. */
  cheersSent: readonly LocalDate[];
  createdAt: string;
}>;

/** What this device last pulled. `account` links belong to `userId`; `device` links to the link token. */
export type LinkCache = Readonly<{
  mode: "account" | "device";
  userId: string | null;
  fetchedAt: string;
  links: readonly LinkView[];
}>;

const toCheer = (row: z.infer<typeof cheerSchema>): LinkCheer => ({
  kind: row.kind,
  localDate: row.local_date,
  at: row.at,
});

/** The account RPC link_view's payload, or null when it does not parse. */
export function parseAccountLinks(payload: unknown): LinkView[] | null {
  const parsed = z.object({ ok: z.literal(true), links: z.array(accountLinkSchema) }).safeParse(payload);
  if (!parsed.success) return null;
  return parsed.data.links.map((row) => ({
    id: row.id,
    kind: row.kind,
    role: row.role,
    name: row.name,
    child: row.child,
    // 6.9: a learner sees only its teacher's cheers, never whether the teacher kept their own day.
    otherKeptToday: row.role === "learner" ? null : row.other_kept_today,
    recitedToday: row.recited_today,
    together: row.together
      ? { days: row.together.days, through: row.together.through, onHold: row.together.on_hold }
      : null,
    otherStreak: row.other_streak,
    shareKept: row.share_kept,
    shareTogether: row.share_together,
    cheersIn: row.cheers_in.map(toCheer),
    cheersSent: row.cheers_sent,
    createdAt: row.created_at,
  }));
}

/** link-days `pull`: a child device's links, which carry only the adult's name and the cheers sent to it. */
export function parseDeviceLinks(payload: unknown): LinkView[] | null {
  const parsed = z.object({ ok: z.literal(true), links: z.array(deviceLinkSchema) }).safeParse(payload);
  if (!parsed.success) return null;
  return parsed.data.links.map((row) => ({
    id: row.id,
    kind: row.kind,
    role: row.role,
    name: row.name,
    child: false,
    otherKeptToday: null,
    recitedToday: null,
    together: null,
    otherStreak: null,
    shareKept: true,
    shareTogether: false,
    cheersIn: row.cheers_in.map(toCheer),
    cheersSent: [],
    createdAt: row.created_at,
  }));
}

export const linkCacheSchema: z.ZodType<LinkCache> = z.object({
  mode: z.enum(["account", "device"]),
  userId: z.string().nullable(),
  fetchedAt: z.string(),
  links: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(LINK_KINDS),
      role: z.enum(["buddy", "teacher", "learner", "parent", "child"]),
      name: z.string().nullable(),
      child: z.boolean(),
      otherKeptToday: z.boolean().nullable(),
      recitedToday: z.boolean().nullable(),
      together: z.object({ days: z.number(), through: localDate.nullable(), onHold: z.boolean() }).nullable(),
      otherStreak: z.number().nullable(),
      shareKept: z.boolean(),
      shareTogether: z.boolean(),
      cheersIn: z.array(z.object({ kind: z.enum(CHEER_KINDS), localDate: localDate, at: z.string() })),
      cheersSent: z.array(localDate),
      createdAt: z.string(),
    }),
  ),
});

/** The cache as this viewer may use it: account links only for the account that pulled them. */
export function linksFor(
  cache: LinkCache | null,
  viewer: Readonly<{ userId: string | null; child: boolean }>,
): readonly LinkView[] {
  if (!cache) return [];
  if (cache.mode === "device") return viewer.child ? cache.links : [];
  // P-14: a child profile has no buddies, even when signed in.
  if (viewer.userId === null || cache.userId !== viewer.userId) return [];
  return viewer.child ? cache.links.filter((link) => link.kind !== "buddy") : cache.links;
}

/** Statuses that mean today was recited, for the other side's "Kept today". */
const TODAY_KEPT: ReadonlySet<DayStatus> = new Set<DayStatus>(["done", "made_up", "earned_back"]);

export type LinkDayRow = Readonly<{
  local_date: LocalDate;
  state: "kept" | "held" | "open";
  final: boolean;
  recited: boolean;
}>;

/**
 * D-52: this device's day rows for the last LINK_POST_DAYS dates through today. Kept is any covered
 * day (wird, made up, earned back, grace, excused, or a rest day); held is a day inside the user's
 * pause; open is anything else. A date is final once it can no longer change by itself: before
 * yesterday, or yesterday once its make-up window has closed or it is already kept. An earn-back or
 * a later excuse can still raise a final date, and the next post says so.
 *
 * Today is never final, and today's row drives only the other side's "Kept today", so it says kept
 * only for a recited day (done, made up or earned back). An excused or rest day reads as "nothing yet"
 * until it is final, then counts toward days kept together: the other person never sees which.
 */
export function linkDayRows(
  input: Readonly<{
    days: readonly HabitDay[];
    today: LocalDate;
    pause: HabitPause | null;
    rest: RestWeekdays | null;
    /** Yesterday's make-up window is still open. */
    makeUpPending: boolean;
    /** A listener entry was logged today (6.9). */
    recitedToday: boolean;
  }>,
): LinkDayRow[] {
  const byDate = new Map(input.days.map((day) => [day.localDate, day]));
  const yesterday = addDays(input.today, -1);
  return datesBetween(addDays(input.today, -(LINK_POST_DAYS - 1)), input.today).map((date) => {
    const status = byDate.get(date)?.status ?? null;
    const inPause = input.pause !== null && date >= input.pause.start && date <= input.pause.end;
    let state: LinkDayRow["state"];
    if (status === "paused") state = inPause || !isRestDay(input.rest, date) ? "held" : "kept";
    else if (status !== null) state = "kept";
    else state = inPause ? "held" : "open";
    const final = date < yesterday || (date === yesterday && (state !== "open" || !input.makeUpPending));
    if (date === input.today && state === "kept" && !(status !== null && TODAY_KEPT.has(status))) state = "open";
    return { local_date: date, state, final, recited: date === input.today && input.recitedToday };
  });
}

/**
 * D-51 buddyKeptToday: the buddies who share "Kept today", kept it, and whose cue this device has on.
 * Names come back in link order; a name the server left out is skipped.
 */
export function buddiesKeptToday(links: readonly LinkView[], cueOff: ReadonlySet<string>): string[] {
  return links.flatMap((link) =>
    link.kind === "buddy" && link.otherKeptToday === true && !cueOff.has(link.id) && link.name ? [link.name] : [],
  );
}

/** 6.9: Home's buddy row names every buddy who kept today and shares it, whatever the cue switch says. */
export function homeBuddies(links: readonly LinkView[]): string[] {
  return buddiesKeptToday(links, new Set());
}

export type ReceivedCheer = Readonly<{ linkId: string; kind: LinkCheerKind; from: string | null; at: string }>;

/**
 * GR1-03: a wave is the one preset that asks nothing of the receiver, so it may reach someone away:
 * it waits up to 3 days for the receiver's next reminder or open. Every other cheer is for its day.
 */
export const WAVE_REACH_MS = 3 * 24 * 3_600_000;

/** A cheer whose words depend on the sender's own day ("together"), held back while the receiver is away. */
export function isContingentCheer(kind: LinkCheerKind): boolean {
  return kind === "together";
}

/** One received cheer, for remembering that a reminder already carried it. */
export function cheerKey(cheer: Pick<ReceivedCheer, "linkId" | "at">): string {
  return `${cheer.linkId}|${cheer.at}`;
}

/**
 * 3.17: the cheers that arrived on the receiver's today (by the receiver's clock), oldest first. With
 * `now` and `lastKept`, a wave from the last 3 days joins them while the receiver has kept no day
 * since it came (GR1-03): it reaches a buddy who was away, and someone who was here that day already
 * had it. Home shows them all day, so cheer.sent ("or when they open Hafiz") stays true for a receiver
 * who already finished; only the reminder prefix stops once the day is kept (plannerCheer).
 */
export function cheersToday(
  links: readonly LinkView[],
  input: Readonly<{
    today: LocalDate;
    dateOf: (at: Date) => LocalDate;
    now?: Date;
    /** The receiver's latest kept day through today, or null for none. Left out, no older wave. */
    lastKept?: LocalDate | null;
  }>,
): ReceivedCheer[] {
  const out: ReceivedCheer[] = [];
  const now = input.now?.getTime() ?? null;
  for (const link of links) {
    for (const cheer of link.cheersIn) {
      const at = new Date(cheer.at);
      if (Number.isNaN(at.getTime())) continue;
      const date = input.dateOf(at);
      const today = date === input.today;
      const waveWaiting =
        cheer.kind === "wave" &&
        now !== null &&
        input.lastKept !== undefined &&
        (input.lastKept === null || input.lastKept < date) &&
        at.getTime() <= now &&
        now - at.getTime() < WAVE_REACH_MS;
      if (!today && !waveWaiting) continue;
      out.push({ linkId: link.id, kind: cheer.kind, from: link.name, at: cheer.at });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/**
 * 3.17: the cheer that rides the receiver's next reminder today: the latest one with a name, other
 * than "Heard you today", which shows on Home only, and other than one a reminder already carried
 * (`spent`, by cheerKey), so one cheer is announced once. Null when none waits.
 */
export function plannerCheer(
  cheers: readonly ReceivedCheer[],
  spent: ReadonlySet<string> = new Set(),
): Readonly<{ kind: "wave" | "together" | "cheer"; from: string; key: string; until: string | null }> | null {
  for (let index = cheers.length - 1; index >= 0; index -= 1) {
    const cheer = cheers[index];
    if (cheer.kind === "heard" || !cheer.from || spent.has(cheerKey(cheer))) continue;
    // A wave rides the next reminder until 3 days after it was sent; any other cheer only today's.
    const until = cheer.kind === "wave" ? new Date(Date.parse(cheer.at) + WAVE_REACH_MS).toISOString() : null;
    return { kind: cheer.kind, from: cheer.from, key: cheerKey(cheer), until };
  }
  return null;
}

/**
 * The zone name a link post sends. An IANA name goes as it is. Without one, lib/habit/dates.ts gives
 * an ISO-style offset ("UTC+03:00", east positive), which Postgres reads as a POSIX zone, where the
 * sign means west: "UTC+03:00" would be UTC-3 and the server would judge today against the wrong
 * date. The POSIX form with the sign turned over ("UTC-03:00") is the same offset to Postgres.
 */
export function linkZoneName(zone: string): string {
  const offset = /^UTC([+-])(\d{2}):(\d{2})$/.exec(zone);
  if (!offset) return zone;
  return `UTC${offset[1] === "+" ? "-" : "+"}${offset[2]}:${offset[3]}`;
}

/** The presets this side may send on a link (8.2.17, 6.9). The "together" preset ("Done for today. Rooting for you.") needs today kept. */
export function cheerChoices(link: LinkView, keptToday: boolean): LinkCheerKind[] {
  const all =
    link.role === "buddy"
      ? BUDDY_CHEERS
      : link.role === "teacher"
        ? TEACHER_CHEERS
        : link.role === "parent"
          ? PARENT_CHEERS
          : [];
  return all.filter((kind) => kind !== "together" || keptToday);
}

/** One cheer a day per side of a link, by the sender's local date. */
export function cheeredToday(link: LinkView, today: LocalDate): boolean {
  return link.cheersSent.includes(today);
}

/** 3.13: whether the 2-hour background interval is needed. */
export function linkCount(links: readonly LinkView[]): number {
  return links.length;
}

/** The days-kept-together figure to show, or null while there is none. */
export function togetherShown(link: LinkView): LinkTogether | null {
  return link.kind === "buddy" && link.together && link.together.through ? link.together : null;
}

/** GR1-06: the days-kept-together figures both sides celebrate once, with one plain line. */
export const TOGETHER_MILESTONES = [7, 30, 100] as const;
/** A milestone shows while the figure is within this many days past it, so a late pull never revives an old one. */
export const TOGETHER_MILESTONE_DAYS = 7;
/** The synced key that records a link's milestone as shown on this account: habit_celebrated_link<id>_<days>. */
export const TOGETHER_MILESTONE_PREFIX = "habit_celebrated_link";

export function togetherMilestoneKey(linkId: string, days: number): string {
  return `${TOGETHER_MILESTONE_PREFIX}${linkId}_${days}`;
}

export type TogetherMilestone = Readonly<{ linkId: string; name: string; days: number; key: string }>;

/**
 * GR1-06 (6.9, D-52): a buddy link whose days kept together just reached 7, 30 or 100, not on hold.
 * The server computes one figure for both sides, so each side reaches it from its own pull and sees
 * the line once: `shownOn` maps each recorded key to the local date it was first shown, and a key
 * first shown on an earlier date is done. The line names the figure only, never a stake.
 */
export function togetherMilestones(
  links: readonly LinkView[],
  shownOn: ReadonlyMap<string, LocalDate>,
  today: LocalDate,
): TogetherMilestone[] {
  return links.flatMap((link) => {
    const together = togetherShown(link);
    if (!together || together.onHold || !link.name) return [];
    const value = [...TOGETHER_MILESTONES]
      .reverse()
      .find((days) => together.days >= days && together.days < days + TOGETHER_MILESTONE_DAYS);
    if (value === undefined) return [];
    const key = togetherMilestoneKey(link.id, value);
    const first = shownOn.get(key);
    return first === undefined || first === today ? [{ linkId: link.id, name: link.name, days: value, key }] : [];
  });
}

/** The first buddy figure for the buddy evening's "Days kept together" line (notifTBuddyZ4). */
export function togetherForBuddy(links: readonly LinkView[], name: string): number | null {
  const link = links.find((item) => item.kind === "buddy" && item.name === name);
  const together = link ? togetherShown(link) : null;
  return together && together.days > 0 && !together.onHold ? together.days : null;
}

/** The kinds of link this viewer may add from the link screen (6.9, P-14). */
export function linkOffers(input: Readonly<{ links: readonly LinkView[]; child: boolean; signedIn: boolean }>): {
  buddy: boolean;
  teacher: boolean;
  childDevice: boolean;
  parentCode: boolean;
  childTeacher: boolean;
} {
  const has = (role: LinkRole) => input.links.some((link) => link.role === role);
  const buddies = input.links.filter((link) => link.kind === "buddy").length;
  if (input.child) {
    return {
      buddy: false,
      teacher: false,
      childDevice: false,
      parentCode: !has("child"),
      childTeacher: has("child") && !input.links.some((link) => link.kind === "teacher"),
    };
  }
  return {
    buddy: input.signedIn && buddies < MAX_BUDDIES,
    teacher: input.signedIn && !has("learner"),
    childDevice: input.signedIn,
    parentCode: false,
    childTeacher: false,
  };
}
