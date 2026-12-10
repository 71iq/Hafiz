import { z } from "zod";
import type { AppDatabase } from "@/lib/database/types";
import { readLocalSetting, writeLocalSetting } from "@/lib/notifications/settings";
import { storePick } from "@/lib/engagement/log";
import type { ThemeMode, ThemePalette } from "@/lib/settings/theme-palettes";
import { WIDGET_PICK_SURFACE, widgetPickId } from "@/lib/widget/copy";
import { loadWidgetInput } from "@/lib/widget/load";
import { widgetPlatform } from "@/lib/widget/platform";
import { refreshStudyStep } from "@/lib/widget/study-step";
import type { WidgetPlacement } from "@/lib/widget/platform-types";
import { serializeWidgetTimeline } from "@/lib/widget/schema";
import { buildPageWidgetTimeline, serializePageWidgetTimeline } from "@/lib/widget/page";
import {
  buildWidgetTimelineWithPicks,
  selectWidgetEntry,
  widgetSittingPrayer,
  type WidgetPick,
} from "@/lib/widget/timeline";

export type WidgetPublishOptions = Readonly<{
  language: "en" | "ar";
  themeMode: ThemeMode;
  effectiveTheme: ThemePalette;
}>;

export type WidgetPublishResult =
  | Readonly<{ status: "unsupported" }>
  | Readonly<{ status: "waiting" }>
  | Readonly<{ status: "published"; placement: WidgetPlacement }>
  | Readonly<{ status: "failed" }>;

let latestOptions: WidgetPublishOptions | null = null;

/**
 * 3.13: the language and theme of the last publish from the app, kept on the device so the periodic
 * work, which has no screen, words and colors the widget the same way.
 */
const WIDGET_OPTIONS_KEY = "device_widget_publish_options";
const PALETTES = ["beige", "dark", "white", "amoled"] as const;
const optionsSchema = z.object({
  language: z.enum(["en", "ar"]),
  themeMode: z.enum([...PALETTES, "system"]),
  effectiveTheme: z.enum(PALETTES),
});
let storedOptions: string | null = null;

async function rememberOptions(db: AppDatabase, options: WidgetPublishOptions): Promise<void> {
  const value = JSON.stringify(options);
  if (value === storedOptions) return;
  try {
    await writeLocalSetting(db, WIDGET_OPTIONS_KEY, options);
    storedOptions = value;
  } catch (error) {
    console.warn("[Widget] Could not remember the widget's language and theme:", error);
  }
}

/**
 * 3.13: publishes from background work. With no screen having set the options in this runtime, it
 * uses the ones the app last published with; with none stored, it publishes nothing.
 */
export async function publishWidgetInBackground(db: AppDatabase): Promise<WidgetPublishResult> {
  if (!latestOptions) {
    const stored = await readLocalSetting(db, WIDGET_OPTIONS_KEY, optionsSchema).catch(() => null);
    if (!stored) return { status: "waiting" };
    latestOptions = stored;
    storedOptions = JSON.stringify(stored);
  }
  return publishWidget(db);
}
let queued: Promise<WidgetPublishResult> | null = null;
let chain: Promise<unknown> = Promise.resolve();

/** The app language and theme the next run words and colors the timeline with. */
export function setWidgetPublishOptions(options: WidgetPublishOptions): void {
  latestOptions = options;
}

/** Runs `work` after every run already queued, never alongside one. */
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.then(work);
  chain = run.catch(() => undefined);
  return run;
}

async function runPublish(db: AppDatabase, celebration?: AbortSignal): Promise<WidgetPublishResult> {
  const now = new Date();
  if (!widgetPlatform.supported) return { status: "unsupported" };
  const options = latestOptions;
  if (!options || celebration?.aborted) return { status: "waiting" };
  let json: string;
  let pageJson: string | null;
  let newPicks: WidgetPick[] = [];
  try {
    const input = await loadWidgetInput(db, { now, ...options });
    const { timeline, picks } = buildWidgetTimelineWithPicks(input);
    newPicks = picks.filter((pick) => input.picks?.get(widgetPickId(pick.date, pick.slot)) !== pick.key);
    if (selectWidgetEntry(timeline, now.getTime(), true).kind !== "entry") {
      throw new Error("The new timeline has no entry for now");
    }
    json = serializeWidgetTimeline(timeline);
    // Engagement 4.10: the "Today's page" widget follows the same entries; null without a plan.
    const page = buildPageWidgetTimeline(timeline, {
      clock: input.clockInput.clock,
      plan: input.plan,
      page: input.page ?? null,
      language: input.language,
      showNumbers: input.showNumbers,
      minimum: input.minimum,
      lighter: input.lighter,
      sittingPrayer: (date) => widgetSittingPrayer(input.clockInput, date),
    });
    pageJson = page ? serializePageWidgetTimeline(page) : null;
  } catch (error) {
    if (celebration?.aborted) return { status: "waiting" };
    // Never log the timeline itself: it holds the person's streak and plan.
    console.warn("[Widget] Could not publish:", error);
    await widgetPlatform.clear().catch((clearError: unknown) => console.warn("[Widget] Could not clear:", clearError));
    return { status: "failed" };
  }
  try {
    if (celebration?.aborted) return { status: "waiting" };
    const placement = await widgetPlatform.publish(json, Boolean(celebration), pageJson);
    await storeWidgetPicks(db, newPicks, now);
    await rememberOptions(db, options);
    // GR3 review: the load worded the step last read today; the resolver's fresh answer follows.
    refreshStudyStep(db, () => void publishWidget(db));
    return { status: "published", placement };
  } catch (error) {
    // Native rejected it (E_WIDGET_INVALID) and has already cleared its stored timeline.
    console.warn("[Widget] Could not publish:", error);
    return { status: "failed" };
  }
}

/**
 * D-10: the lines this publish chose that differ from the stored ones, so the next replan keeps
 * them. A failed write only loses the memory, never the widget.
 */
async function storeWidgetPicks(db: AppDatabase, picks: readonly WidgetPick[], now: Date): Promise<void> {
  try {
    for (const pick of picks) {
      await storePick(db, { surface: WIDGET_PICK_SURFACE, date: pick.date, slot: pick.slot, key: pick.key, now });
    }
  } catch (error) {
    console.warn("[Widget] Could not store the widget lines:", error);
  }
}

/**
 * Spec 6.4: builds the next 7 days and hands them to the widget. Runs never overlap, and calls made
 * while one run waits share that queued run, which reads the latest options when it starts. It
 * publishes even with no widget placed, so a widget added later, or the add dialog's preview, shows
 * today's state at once. Any failure clears the widget to its neutral state rather than leave a
 * possibly stale one.
 */
export function publishWidget(db: AppDatabase, celebration?: AbortSignal): Promise<WidgetPublishResult> {
  // A new local event must get its own ordered update, even if a silent refresh is already queued.
  if (celebration) return serialized(() => runPublish(db, celebration));
  if (queued) return queued;
  const run: Promise<WidgetPublishResult> = serialized(() => {
    if (queued === run) queued = null;
    return runPublish(db);
  });
  queued = run;
  return run;
}

type RefreshListener = () => void;
const refreshListeners = new Set<RefreshListener>();

/** Asks the publishing lifecycle to republish now, as after Show numbers changes. */
export function requestWidgetRefresh(): void {
  for (const listener of refreshListeners) listener();
}

export function subscribeWidgetRefresh(listener: RefreshListener): () => void {
  refreshListeners.add(listener);
  return () => {
    refreshListeners.delete(listener);
  };
}
