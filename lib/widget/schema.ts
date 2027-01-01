import { z } from "zod";
import {
  WIDGET_DAY_MARKS,
  WIDGET_FLAMES,
  WIDGET_LEVELS,
  WIDGET_HORIZON_DAYS,
  WIDGET_LINE_TAPS,
  WIDGET_MAX_BYTES,
  WIDGET_MAX_ENTRIES,
  WIDGET_MAX_INSTANT,
  WIDGET_MAX_SPAN_MS,
  WIDGET_MAX_TIER,
  WIDGET_MIN_INSTANT,
  WIDGET_POSES,
  WIDGET_SCENES,
  WIDGET_STATES,
  WIDGET_TAPS,
  WIDGET_TIMELINE_VERSION,
  WIDGET_WEEK_DAYS,
  type WidgetTimeline,
} from "@/lib/widget/types";

/**
 * Spec 7.4. The Kotlin parser enforces the same rules, so a timeline JavaScript accepts is one native
 * accepts. Unknown keys are rejected on both sides.
 */
export class WidgetTimelineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WidgetTimelineError";
  }
}

// Rule 9: no C0 control character or DEL anywhere in a string.
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F]/;
const COLOR = /^#[0-9A-F]{6}$/;
const TIME_ZONE = /^[A-Za-z0-9_+\-/:]+$/;

export const widgetInstant = z.number().int().min(WIDGET_MIN_INSTANT).max(WIDGET_MAX_INSTANT);

export function widgetText(min: number, max: number) {
  return z
    .string()
    .min(min)
    .max(max)
    .refine((value) => !CONTROL_CHARACTER.test(value), "control character");
}

const colorsSchema = z.strictObject({
  surface: z.string().regex(COLOR),
  textPrimary: z.string().regex(COLOR),
  textSecondary: z.string().regex(COLOR),
  accent: z.string().regex(COLOR),
  accentText: z.string().regex(COLOR),
});

const daylightSchema = z
  .array(
    z.strictObject({
      startsAt: widgetInstant,
      sunriseHour: z.number().int().min(1).max(19),
      sunsetHour: z.number().int().min(5).max(23),
    }).refine(({ sunriseHour, sunsetHour }) => sunsetHour - sunriseHour >= 4 && sunsetHour - sunriseHour <= 20),
  )
  .max(WIDGET_HORIZON_DAYS)
  .refine((days) => days.every((day, i) => i === 0 || day.startsAt > days[i - 1].startsAt));

export function createWidgetTimelineSchema<TEntry extends z.core.$ZodType<{ startsAt: number }>>(
  version: number,
  entry: TEntry,
  extra: { daylight?: typeof daylightSchema } = {},
) {
  return z
    .strictObject({
      ...extra,
      version: z.literal(version),
      generatedAt: widgetInstant,
      expiresAt: widgetInstant,
      timeZone: z.string().min(1).max(64).regex(TIME_ZONE),
      language: z.enum(["en", "ar"]),
      direction: z.enum(["ltr", "rtl"]),
      colorMode: z.enum(["fixed", "system"]),
      colors: colorsSchema.nullable(),
      entries: z.array(entry).min(1).max(WIDGET_MAX_ENTRIES),
    })
    .superRefine((timeline, context) => {
      const issue = (message: string) => context.addIssue({ code: "custom", message });
      if (timeline.direction !== (timeline.language === "ar" ? "rtl" : "ltr")) issue("direction");
      if ((timeline.colorMode === "fixed") !== (timeline.colors !== null)) issue("colors");
      const { entries } = timeline;
      // Zod still runs this after the length check failed.
      if (entries.length === 0) return;
      if (entries[0].startsAt !== timeline.generatedAt) issue("first entry");
      for (let index = 1; index < entries.length; index += 1) {
        if (entries[index].startsAt <= entries[index - 1].startsAt) issue("order");
      }
      if (timeline.expiresAt <= entries[entries.length - 1].startsAt) issue("expiry");
      if (timeline.expiresAt - timeline.generatedAt > WIDGET_MAX_SPAN_MS) issue("span");
    });
}

const entrySchema = z
  .strictObject({
    startsAt: widgetInstant,
    state: z.enum(WIDGET_STATES),
    level: z.enum(WIDGET_LEVELS),
    scene: z.enum(WIDGET_SCENES),
    pose: z.enum(WIDGET_POSES).nullable(),
    flame: z.enum(WIDGET_FLAMES),
    tier: z.number().int().min(0).max(WIDGET_MAX_TIER),
    count: widgetText(1, 12).nullable(),
    line: widgetText(1, 48).nullable(),
    lineKey: z.boolean(),
    note: widgetText(1, 80).nullable(),
    later: widgetText(1, 48).nullable(),
    laterChip: widgetText(1, 16).nullable(),
    week: z.array(z.strictObject({ mark: z.enum(WIDGET_DAY_MARKS), label: widgetText(1, 3) })).length(WIDGET_WEEK_DAYS),
    month: z
      .strictObject({ label: widgetText(1, 40), short: widgetText(1, 16), percent: z.number().int().min(0).max(100) })
      .nullable(),
    contentDescription: widgetText(1, 400),
    tap: z.enum(WIDGET_TAPS),
    lineTap: z.enum(WIDGET_LINE_TAPS).nullable(),
    lineDescription: widgetText(1, 400).nullable(),
  })
  .refine((entry) => entry.count !== null || entry.line !== null, "count or line")
  .refine(
    (entry) =>
      (entry.lineTap === null) === (entry.lineDescription === null) && (entry.lineTap === null || entry.line !== null),
    "line tap",
  );

export const widgetTimelineSchema = createWidgetTimelineSchema(WIDGET_TIMELINE_VERSION, entrySchema, { daylight: daylightSchema });

/** Validates a timeline against its schema and returns its JSON, or throws WidgetTimelineError. */
export function serializeCheckedTimeline(
  schema: Readonly<{ safeParse(input: unknown): z.ZodSafeParseResult<unknown> }>,
  timeline: unknown,
  label: string,
  maxBytes = WIDGET_MAX_BYTES,
): string {
  const parsed = schema.safeParse(timeline);
  if (!parsed.success) {
    throw new WidgetTimelineError(
      `Invalid ${label}: ${parsed.error.issues.map((issue) => issue.message).join(", ")}`,
    );
  }
  const json = JSON.stringify(timeline);
  if (utf8Length(json) > maxBytes) throw new WidgetTimelineError(`${label[0].toUpperCase()}${label.slice(1)} is too large`);
  return json;
}

/** UTF-8 byte length, counted the way the native side reads the stored file. */
export function utf8Length(text: string): number {
  let bytes = 0;
  const len = text.length;
  for (let i = 0; i < len; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** Validates the timeline and returns its JSON, or throws WidgetTimelineError (rule 10 included). */
export function serializeWidgetTimeline(timeline: WidgetTimeline): string {
  return serializeCheckedTimeline(widgetTimelineSchema, timeline, "widget timeline", WIDGET_MAX_BYTES);
}
