import type { DatabaseExecutor } from "@/lib/database/types";
import { addDays, diffDays, localDateOf, type LocalDate } from "@/lib/habit/dates";
import { copyMetaOf } from "@/lib/engagement/copy-meta";
import type { EngagementEvent } from "@/lib/engagement/log";
import type { LinkCache, LinkCheerKind } from "@/lib/engagement/links";

/**
 * Engagement spec v4, 9.5 (GR2-04): the cross-user signals the opt-in summary adds in its version 2.
 * All of it is counted on this device from its own logs and goes only when the person sends the
 * summary they have read:
 *
 * - templates: for each copy template key, how often a planned surface picked it and how often a
 *   notification with it was opened, per week back from the send date (w1 is the 7 days before
 *   today, w4 the fourth week back). Keys only, never text, and nothing finer than the week.
 * - homeCards: for each Home card, the days it showed and the taps on it in the last 28 days.
 * - links: cheers sent and received, and waves sent and received, in the last 28 days, and a band
 *   for the longest days kept together of any buddy link (0, 1, 7, 30 or 100 and over), or null
 *   without a buddy link that shares them.
 */

export const SIGNAL_WEEKS = 4;

/** The Home cards whose showing and taps are counted (app/(tabs)/home.tsx wraps each one). */
export const HOME_CARD_IDS = [
  "streak",
  "setup",
  "invite",
  "longTerm",
  "motivation",
  "timing",
  "hijri",
  "reliability",
  "welcomeBack",
  "elsewhere",
  "studyForm",
] as const;
export type HomeCardId = (typeof HOME_CARD_IDS)[number];

/** Lower bounds of the days-kept-together bands. */
export const TOGETHER_BANDS = [0, 1, 7, 30, 100] as const;

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

export type TemplateWeek = { pick: number; open: number };
export type SummarySignals = Readonly<{
  templates: Readonly<Record<string, Readonly<Record<string, TemplateWeek>>>>;
  homeCards: Readonly<Record<string, Readonly<{ shown: number; tapped: number }>>>;
  links: Readonly<{
    cheersSent: number;
    cheersReceived: number;
    wavesSent: number;
    wavesReceived: number;
    together: number | null;
  }>;
}>;

/** The week back from `today` that `date` falls in: 1 for the 7 days before today, up to 4; else null. */
export function weekBack(date: LocalDate, today: LocalDate): number | null {
  const back = diffDays(date, today);
  if (back < 1) return null;
  const week = Math.ceil(back / 7);
  return week <= SIGNAL_WEEKS ? week : null;
}

export function togetherBand(days: number | null): number | null {
  if (days === null) return null;
  let band = 0;
  for (const bound of TOGETHER_BANDS) if (days >= bound) band = bound;
  return band;
}

export type SignalOpen = Readonly<{ template_id: string | null; local_date: LocalDate; opened_at: string | null }>;

export function summarySignals(
  input: Readonly<{
    today: LocalDate;
    events: readonly EngagementEvent[];
    opens: readonly SignalOpen[];
    links: LinkCache | null;
  }>,
): SummarySignals {
  const { today } = input;
  const templates: Record<string, Record<string, TemplateWeek>> = {};
  const bump = (key: string | null, date: LocalDate, field: keyof TemplateWeek) => {
    // Only a template key from the bank or a copy pack: never anything else a row might hold.
    if (!key || !KEY_PATTERN.test(key) || !copyMetaOf(key)) return;
    const week = weekBack(date, today);
    if (week === null) return;
    const weeks = (templates[key] ??= {});
    const entry = (weeks[`w${week}`] ??= { pick: 0, open: 0 });
    entry[field] += 1;
  };
  for (const event of input.events) if (event.kind === "pick") bump(event.key, event.localDate, "pick");
  for (const row of input.opens) if (row.opened_at) bump(row.template_id, row.local_date, "open");

  const from = addDays(today, -SIGNAL_WEEKS * 7);
  const recent = input.events.filter((event) => event.localDate >= from && event.localDate < today);
  const homeCards: Record<string, { shown: number; tapped: number }> = {};
  for (const event of recent) {
    if (event.kind !== "home_card" || !event.key || !(HOME_CARD_IDS as readonly string[]).includes(event.key)) continue;
    const entry = (homeCards[event.key] ??= { shown: 0, tapped: 0 });
    if (event.data.action === "shown") entry.shown += 1;
    else if (event.data.action === "tap") entry.tapped += 1;
  }

  const count = (key: "sent" | "received", wave: boolean) =>
    recent.filter((event) => event.kind === "link" && event.key === key && (event.data.cheer === "wave") === wave)
      .length;
  let together: number | null = null;
  for (const link of input.links?.links ?? []) {
    if (link.kind !== "buddy" || !link.together) continue;
    together = Math.max(together ?? 0, link.together.days);
  }
  return {
    templates,
    homeCards,
    links: {
      cheersSent: count("sent", false),
      cheersReceived: count("received", false),
      wavesSent: count("sent", true),
      wavesReceived: count("received", true),
      together: togetherBand(together),
    },
  };
}

// ─── Device logging ────────────────────────────────────────────

/** A Home card showed on `date`: one row per card and date, the first one kept. */
export async function recordHomeCardShown(
  db: DatabaseExecutor,
  card: HomeCardId,
  now: Date = new Date(),
): Promise<void> {
  const date = localDateOf(now);
  await db.runAsync(
    `INSERT OR IGNORE INTO engagement_log (id, kind, local_date, at, surface, slot, key, data)
     VALUES (?, 'home_card', ?, ?, 'home', NULL, ?, '{"action":"shown"}')`,
    [`home_card:${card}:${date}`, date, now.toISOString(), card],
  );
}

let tapCounter = 0;

/** A tap on a control inside a Home card. */
export async function recordHomeCardTap(db: DatabaseExecutor, card: HomeCardId, now: Date = new Date()): Promise<void> {
  tapCounter += 1;
  await db.runAsync(
    `INSERT INTO engagement_log (id, kind, local_date, at, surface, slot, key, data)
     VALUES (?, 'home_card', ?, ?, 'home', NULL, ?, '{"action":"tap"}')`,
    [`home_tap:${card}:${now.getTime()}:${tapCounter}`, localDateOf(now), now.toISOString(), card],
  );
}

/** A preset cheer this device sent. */
export async function recordCheerSent(
  db: DatabaseExecutor,
  linkId: string,
  kind: LinkCheerKind,
  today: LocalDate,
): Promise<void> {
  await db.runAsync(
    `INSERT OR IGNORE INTO engagement_log (id, kind, local_date, at, surface, slot, key, data)
     VALUES (?, 'link', ?, ?, NULL, NULL, 'sent', ?)`,
    [`link_out:${linkId}:${today}`, today, new Date().toISOString(), JSON.stringify({ cheer: kind })],
  );
}

/** The cheers a pull brought, each recorded once by its link and send time. */
export async function recordCheersReceived(
  db: DatabaseExecutor,
  cache: LinkCache,
  now: Date = new Date(),
): Promise<void> {
  for (const link of cache.links) {
    for (const cheer of link.cheersIn) {
      const date = localDateOf(new Date(Date.parse(cheer.at) || now.getTime()));
      await db.runAsync(
        `INSERT OR IGNORE INTO engagement_log (id, kind, local_date, at, surface, slot, key, data)
         VALUES (?, 'link', ?, ?, NULL, NULL, 'received', ?)`,
        [`link_in:${link.id}:${cheer.at}`, date, now.toISOString(), JSON.stringify({ cheer: cheer.kind })],
      );
    }
  }
}
