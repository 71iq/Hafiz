import { z } from "zod";
import { renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { fullMinimum, minimumLeft } from "@/lib/engagement/step";
import { addDays, type LocalDate } from "@/lib/habit/dates";
import { minimumOn, type LighterStart } from "@/lib/habit/minimum";
import { formatNewLines } from "@/lib/i18n/count";
import { strings } from "@/lib/i18n/strings";
import type { DayClock } from "@/lib/notifications/clock";
import { prayerLabel } from "@/lib/notifications/templates";
import type { PrayerName } from "@/lib/prayer/times";
import { joinSentences, keepNumbersTogether, planAt, type WidgetPlanFacts } from "@/lib/widget/copy";
import { utf8Length, WidgetTimelineError } from "@/lib/widget/schema";
import {
  WIDGET_MAX_BYTES,
  WIDGET_MAX_ENTRIES,
  WIDGET_MAX_INSTANT,
  WIDGET_MAX_SPAN_MS,
  WIDGET_MIN_INSTANT,
  WIDGET_TAPS,
  type WidgetColors,
  type WidgetEntryTap,
  type WidgetState,
  type WidgetTimeline,
} from "@/lib/widget/types";

/**
 * Engagement 4.10 and D-24: the "Today's page" content widget, a second Android provider beside the
 * Zayt widget. It shows what today's review starts with: today's first due page from loadTodayWird,
 * a later date's first due page from lib/engagement/due-page.ts (GR1-05, the LR-5 fallback), "Your
 * review is ready" for an ayah plan or a date with no known page, "Done today" once the wird is done
 * (with tomorrow's page when known), and a beginner's first lines. No urgency, no Zayt.
 *
 * Its entries follow the Zayt widget's timeline, which already holds every instant the day's state
 * can change, so both widgets agree on the state at each minute (2.9.1). It is a separate, smaller
 * contract (PageWidgetTimelineParser in android/app/src/main/java/com/anonymous/hafiz/widget/WidgetTimeline.kt)
 * stored beside the main one; a new field needs a version bump on both sides.
 */
export const PAGE_WIDGET_VERSION = 1;
export const PAGE_WIDGET_TITLE_MAX = 64;
export const PAGE_WIDGET_DETAIL_MAX = 64;
export const PAGE_WIDGET_MAX_BYTES = WIDGET_MAX_BYTES;

/** What the content widget reads besides the Zayt widget's input, from loadWidgetInput. */
export type PageWidgetFacts = Readonly<{
  /** Today's first due page (wird.todo[0]) and its surah in the interface language, or null. */
  first: Readonly<{ page: number; surah: string }> | null;
  /**
   * A page plan with new memorization and no page memorized yet: the surah its first lines come
   * from and the day's new lines (0 on a day without them), or null.
   */
  start: Readonly<{ surah: string; newLines: number }> | null;
  /**
   * GR1-05: each later date's first due page, its surah and the date's page count, as the review
   * schedule holds them now. Absent dates show "Your review is ready".
   */
  later?: ReadonlyMap<LocalDate, Readonly<{ page: number; surah: string; pages: number }>>;
}>;

export type PageWidgetEntry = Readonly<{
  /** Epoch ms. The entry lasts until the next entry's startsAt, the last one until expiresAt. */
  startsAt: number;
  /** The 2 by 2 line. */
  title: string;
  /** The 4 by 2 size's second line, or null. */
  detail: string | null;
  /** The spoken label, ending with what `tap` opens. */
  contentDescription: string;
  /** wird opens the study resolver's step (openEntryRoute); home opens Home. */
  tap: WidgetEntryTap;
}>;

export type PageWidgetTimeline = Readonly<{
  version: typeof PAGE_WIDGET_VERSION;
  generatedAt: number;
  expiresAt: number;
  timeZone: string;
  language: "en" | "ar";
  direction: "ltr" | "rtl";
  colorMode: "fixed" | "system";
  colors: WidgetColors | null;
  entries: readonly PageWidgetEntry[];
}>;

export type PageWidgetInput = Readonly<{
  clock: DayClock;
  plan: WidgetPlanFacts;
  page: PageWidgetFacts | null;
  language: "en" | "ar";
  showNumbers: boolean;
  minimum?: Readonly<{ pages: number; minutes: number }>;
  /** LR-6: a lighter week; each entry date weighs its own minimum (minimumOn). `minimum` is the saved one. */
  lighter?: LighterStart | null;
  /** The prayer a date's sitting follows, or null (widgetSittingPrayer). */
  sittingPrayer: (date: LocalDate) => PrayerName | null;
}>;

/**
 * Today counts: 4.10's "done" row once no review is left. "done" itself already means that; a
 * milestone, a return day and a kept earn-back are chosen before the review check (stateOf), so with
 * review left they show DAY-KEPT's content, as "safe" does.
 */
const DONE: ReadonlySet<WidgetState> = new Set<WidgetState>(["done", "milestone", "welcome", "earn_back_done"]);
const DEFAULT_MINIMUM = { pages: 1, minutes: 5 } as const;

type Content = Omit<PageWidgetEntry, "startsAt">;

/**
 * One entry's content from the Zayt widget's entry at the same instant (4.10):
 * - open (and after a fresh start, a make-up or an earn-back): today's first due page with "Today:
 *   {{pages}}, minimum {{step}}" on a page plan today, otherwise "Your review is ready" with the
 *   minimum; the tap opens the resolver's step.
 * - DAY-KEPT (the minimum met, review left): the same page or review, with "Today counts. Review
 *   left", as Home and the Zayt widget say (GOAL-04), not "Done today".
 * - done (and a milestone, return or earn-back day with no review left): "Done today", with the next
 *   sitting after a prayer anchor; the tap opens Home.
 * - start: a beginner's first lines, in every state but done, with today's size on an open day.
 * - a make-up: the page or review with "Yesterday still counts".
 * - a day off (excuse, pause, rest day): the page or review without the minimum, opening Home.
 * With Show numbers off the second line carries no step, page count or line count.
 */
function pageContent(
  entry: Readonly<{ state: WidgetState; tap: WidgetEntryTap }>,
  at: number,
  input: PageWidgetInput,
): Content {
  const { language, showNumbers, clock, plan } = input;
  const s = strings[language];
  const render = (key: string, values: CopyValues = {}) => renderCopy(key, values, { language });
  const date = clock.dateOf(new Date(at));
  const label = (title: string, line: string | null, tap: WidgetEntryTap, makeUp = false): Content => {
    // A wrapped line never leaves a number apart from its word ("page 562", "3 pages").
    const detail = line === null ? null : keepNumbersTogether(line);
    return {
      title,
      detail,
      // While yesterday is open the tap goes to its make-up, so the label does not say "today's wird".
      contentDescription: joinSentences([
        title,
        detail,
        tap === "wird" && !makeUp ? s["w.a11y.open"] : s["w.a11y.home"],
      ]),
      tap,
    };
  };

  // The same review-left rule as the Zayt widget's state: today's facts, and review left for certain
  // once more comes due.
  const kept = entry.state === "safe" || (DONE.has(entry.state) && planAt(plan, clock, new Date(at)).reviewLeft);
  if (DONE.has(entry.state) && !kept) {
    // Tomorrow's page once it is known (4.10 kept or done row), else the next sitting.
    const tomorrow = plan.plan === "pages" ? input.page?.later?.get(addDays(date, 1)) : undefined;
    const tomorrowLine = tomorrow ? render("wp.tomorrow", { surah: tomorrow.surah, page: tomorrow.page }) : null;
    if (tomorrowLine && tomorrowLine.length <= PAGE_WIDGET_DETAIL_MAX) return label(s["wp.done"], tomorrowLine, "home");
    const prayer = input.sittingPrayer(addDays(date, 1));
    const next = prayer ? render("w.nextSitting.after", { prayer: prayerLabel(prayer, language) }) : null;
    return label(s["wp.done"], next ? render("wp.next.sitting", { nextSitting: next }) : null, "home");
  }

  // Today's facts hold until more review comes due later today; later dates have none (LR-5).
  const today = date === plan.date && (plan.moreDueAt === null || at < plan.moreDueAt.getTime());
  const makeUp = entry.state === "make_up";
  // A later date names its own first due page (GR1-05); today's after more review came due does not.
  const laterPage = !today && date > plan.date && plan.plan === "pages" ? (input.page?.later?.get(date) ?? null) : null;
  const first = today && plan.plan === "pages" ? (input.page?.first ?? null) : laterPage;

  // A beginner has no page card, so no page is due on any day until the first page is memorized: the
  // widget names the first lines whatever the day's state, not a review that does not exist. The
  // facts change only through the app, which republishes. The size is today's.
  const start = input.page?.start ?? null;
  if (start && !first) {
    const title = render("wp.start", { surah: start.surah }) ?? s["wp.ayah"];
    let detail: string | null = null;
    if (kept) detail = s["w.safe"];
    else if (makeUp) detail = s["w.makeup.plain"];
    else if (entry.state === "day_off") detail = null;
    else if (showNumbers && start.newLines > 0 && date === plan.date) detail = formatNewLines(start.newLines, language);
    return label(title, detail, entry.tap, makeUp);
  }

  const unit = plan.plan === "ayah" ? "ayah" : "page";
  const minimum = minimumOn(input.minimum ?? DEFAULT_MINIMUM, input.lighter, date);
  const tally = today ? (plan.tally ?? null) : null;
  const progress = tally !== null && !tally.memorizeStep && (tally.pageUnits > 0 || tally.countedMs > 0);
  const step = (progress ? minimumLeft(minimum, tally, unit) : null) ?? fullMinimum(minimum, unit);
  const page = first ? render("wp.next", { surah: first.surah, page: first.page }) : null;
  const title = page?.replace(/ ([0-9\u0660-\u0669]+)$/, "\u00a0$1") ?? s["wp.ayah"];

  let detail: string | null = null;
  if (kept) detail = s["w.safe"];
  else if (makeUp) detail = s["w.makeup.plain"];
  else if (entry.state === "day_off") detail = null;
  else if (showNumbers && first && laterPage) detail = render("wp.today", { pages: laterPage.pages, step });
  else if (showNumbers && first && plan.pagesLeft > 0) detail = render("wp.today", { pages: plan.pagesLeft, step });
  // GR3: this widget names the minimum itself; the Zayt widget's w.steady2 names Home's step.
  else if (showNumbers) detail = render("wp.minimum", { step });
  return label(title, detail, entry.tap, makeUp);
}

function sameContent(a: Content, b: Content): boolean {
  return (
    a.title === b.title && a.detail === b.detail && a.contentDescription === b.contentDescription && a.tap === b.tap
  );
}

/**
 * The content widget's timeline over the Zayt widget's: one entry per change of content, ending when
 * the main timeline ends. Null without a hifz plan, so the widget shows its neutral "Open Hafiz to
 * see today", whose tap opens Home. Pure.
 */
export function buildPageWidgetTimeline(main: WidgetTimeline, input: PageWidgetInput): PageWidgetTimeline | null {
  if (input.plan.plan === "none") return null;
  // The main timeline drops an instant where the Zayt widget looks the same, but more review coming
  // due always changes this widget (today's page goes, a done day is kept), so it is kept here.
  const instants = main.entries.map((entry) => entry.startsAt);
  const moreDue = input.plan.moreDueAt?.getTime() ?? null;
  if (moreDue !== null && moreDue > main.generatedAt && moreDue < main.expiresAt && !instants.includes(moreDue)) {
    instants.push(moreDue);
    instants.sort((a, b) => a - b);
  }
  const entries: PageWidgetEntry[] = [];
  let index = 0;
  for (const startsAt of instants) {
    while (index + 1 < main.entries.length && main.entries[index + 1].startsAt <= startsAt) index += 1;
    const content = pageContent(main.entries[index], startsAt, input);
    const last = entries[entries.length - 1];
    if (last && sameContent(last, content)) continue;
    entries.push({ startsAt, ...content });
  }
  return {
    version: PAGE_WIDGET_VERSION,
    generatedAt: main.generatedAt,
    expiresAt: main.expiresAt,
    timeZone: main.timeZone,
    language: main.language,
    direction: main.direction,
    colorMode: main.colorMode,
    colors: main.colors,
    entries,
  };
}

// The same rules as lib/widget/schema.ts, for this smaller contract.
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F]/;
const instant = z.number().int().min(WIDGET_MIN_INSTANT).max(WIDGET_MAX_INSTANT);
function text(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((value) => !CONTROL_CHARACTER.test(value), "control character");
}
const COLOR = z.string().regex(/^#[0-9A-F]{6}$/);

export const pageWidgetTimelineSchema = z
  .strictObject({
    version: z.literal(PAGE_WIDGET_VERSION),
    generatedAt: instant,
    expiresAt: instant,
    timeZone: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_+\-/:]+$/),
    language: z.enum(["en", "ar"]),
    direction: z.enum(["ltr", "rtl"]),
    colorMode: z.enum(["fixed", "system"]),
    colors: z
      .strictObject({ surface: COLOR, textPrimary: COLOR, textSecondary: COLOR, accent: COLOR, accentText: COLOR })
      .nullable(),
    entries: z
      .array(
        z.strictObject({
          startsAt: instant,
          title: text(PAGE_WIDGET_TITLE_MAX),
          detail: text(PAGE_WIDGET_DETAIL_MAX).nullable(),
          contentDescription: text(400),
          tap: z.enum(WIDGET_TAPS),
        }),
      )
      .min(1)
      .max(WIDGET_MAX_ENTRIES),
  })
  .superRefine((timeline, context) => {
    const issue = (message: string) => context.addIssue({ code: "custom", message });
    if (timeline.direction !== (timeline.language === "ar" ? "rtl" : "ltr")) issue("direction");
    if ((timeline.colorMode === "fixed") !== (timeline.colors !== null)) issue("colors");
    const { entries } = timeline;
    if (entries.length === 0) return;
    if (entries[0].startsAt !== timeline.generatedAt) issue("first entry");
    for (let index = 1; index < entries.length; index += 1) {
      if (entries[index].startsAt <= entries[index - 1].startsAt) issue("order");
    }
    if (timeline.expiresAt <= entries[entries.length - 1].startsAt) issue("expiry");
    if (timeline.expiresAt - timeline.generatedAt > WIDGET_MAX_SPAN_MS) issue("span");
  });

/** Validates the content widget's timeline and returns its JSON, or throws WidgetTimelineError. */
export function serializePageWidgetTimeline(timeline: PageWidgetTimeline): string {
  const parsed = pageWidgetTimelineSchema.safeParse(timeline);
  if (!parsed.success) {
    throw new WidgetTimelineError(
      `Invalid page widget timeline: ${parsed.error.issues.map((issue) => issue.message).join(", ")}`,
    );
  }
  const json = JSON.stringify(timeline);
  if (utf8Length(json) > PAGE_WIDGET_MAX_BYTES) throw new WidgetTimelineError("Page widget timeline is too large");
  return json;
}
