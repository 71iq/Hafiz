package com.anonymous.hafiz.widget

import android.util.JsonReader
import android.util.JsonToken
import java.io.StringReader
import java.math.BigDecimal
import java.util.TimeZone

/**
 * The widget timeline contract, mirroring lib/widget/types.ts and lib/widget/schema.ts (spec 7,
 * engagement spec v4 section 4). Both sides enforce the same rules, so a timeline JavaScript accepts
 * is one this parser accepts. A new field needs a version bump on both sides. JS and native ship
 * together in each APK, so a timeline of another version renders the neutral state until Hafiz next
 * publishes.
 */
data class WidgetColors(
  val surface: Int,
  val textPrimary: Int,
  val textSecondary: Int,
  val accent: Int,
  val accentText: Int,
)

/** One day of the 4 by 2 widget's week row. */
data class WidgetDay(val mark: String, val label: String)

/**
 * Engagement 4.5, 6.6 (v5): the 4 by 2 month ring. `label` is w.note.month, `short` its count alone
 * for a size where the label does not fit, `percent` the share filled; 100 shows the month-ring mark.
 */
data class WidgetMonth(val label: String, val short: String, val percent: Int)

data class WidgetEntry(
  val startsAt: Long,
  val state: String,
  /** Engagement 4.3: none, calm, steady, eager, last or rest. Deadline poses have their own loops. */
  val level: String,
  val scene: String,
  /** Null when Show Zayt is off. */
  val pose: String?,
  val flame: String,
  val tier: Int,
  val count: String?,
  val line: String?,
  /** The 2 by 1 sizes show the line beside the count only when this is set (engagement 4.5). */
  val lineKey: Boolean,
  /** Spoken only, in contentDescription. */
  val note: String?,
  /** The waiting Later reminder's time, shown on the wide sizes, or null. */
  val later: String?,
  /** v4: the Later chip's label where the entry offers Later, or null (engagement 2.8.1, 4.6). */
  val laterChip: String?,
  /** Seven days, oldest first. */
  val week: List<WidgetDay>,
  /** The month ring, or null on days it does not show. */
  val month: WidgetMonth?,
  /** The spoken label, ending with what `tap` opens. */
  val contentDescription: String,
  val tap: String,
  /** The tap while the line shows (the Friday al-Kahf line), or null; a size that hides the line keeps `tap`. */
  val lineTap: String?,
  /** The label while the line shows with `lineTap`, or null without one. */
  val lineDescription: String?,
)

data class WidgetTimeline(
  val generatedAt: Long,
  val expiresAt: Long,
  val timeZone: String,
  val language: String,
  val rtl: Boolean,
  /** Null for the app's System theme: the layouts' resource colors then follow the launcher. */
  val colors: WidgetColors?,
  val entries: List<WidgetEntry>,
  val daylight: List<WidgetDaylight>,
)

/** A reason code only, never content from the timeline. */
class InvalidTimelineException(val reason: String) : Exception(reason)

object WidgetLimits {
  // V7 supplies local daylight hours separately from the entry budget.
  const val VERSION = 7
  /** The lamp's lifetime tier, capped: lit_t0 to lit_t8 (WidgetArt.flame). */
  const val MAX_TIER = 8
  const val MAX_ENTRIES = 64
  const val MAX_BYTES = 65_536
  const val MAX_SPAN_MS = 7L * 86_400_000L + 2L * 3_600_000L
  const val MIN_INSTANT = 1_577_836_800_000L
  const val MAX_INSTANT = 4_102_444_800_000L
  val STATES = setOf(
    "begin", "fresh_start", "open_day", "open_evening", "make_up", "earn_back_open",
    "earn_back_done", "done", "welcome", "safe", "milestone", "day_off", "rest",
  )
  val SCENES = setOf(
    "dawn", "morning", "day", "golden", "dusk", "night", "midnight", "sunrise", "radiant", "radiant_high", "radiant_late", "radiant_night", "milestone", "calm",
    "dawn_rose",
  )
  val POSES = setOf(
    "rest", "warm", "wave", "glow", "open", "shimmer", "milestone", "sit", "glow_halo", "open_halo", "warm_halo", "shimmer_halo",
    "eager", "bounce_up", "lean_in", "antsy", "ready", "sit_halo",
    "worried", "anxious", "panicked",
    "bashful", "balance", "proud", "cherish", "beaming", "wistful", "startled", "flustered", "hopeful", "curious", "sleepy",
    "playful", "droopy", "peeking", "uneasy", "hourglass", "braced", "jolted", "dashing", "frazzled",
  )
  val LEVELS = setOf("none", "calm", "steady", "eager", "last", "rest")
  val FLAMES = setOf("lit", "unlit", "glow", "outline")
  val DAY_MARKS = setOf("lit", "kept", "open", "empty")
  const val WEEK_DAYS = 7
  val TAPS = setOf("wird", "home")
  val LINE_TAPS = setOf("kahf")
}

object WidgetTimelineParser {
  private val TOP_KEYS = setOf("version", "generatedAt", "expiresAt", "timeZone", "language", "direction", "colorMode", "colors", "entries")
  private val ENTRY_KEYS = setOf(
    "startsAt", "state", "level", "scene", "pose", "flame", "tier", "count", "line", "lineKey", "note", "later", "laterChip", "week",
    "month", "contentDescription", "tap", "lineTap", "lineDescription",
  )
  private val DAY_KEYS = setOf("mark", "label")
  private val MONTH_KEYS = setOf("label", "short", "percent")
  private val COLOR_KEYS = setOf("surface", "textPrimary", "textSecondary", "accent", "accentText")
  private val COLOR = Regex("^#[0-9A-F]{6}$")
  private val TIME_ZONE = Regex("^[A-Za-z0-9_+\\-/:]+$")

  /** Rules 7.4. Throws InvalidTimelineException with a reason code. */
  fun parse(json: String): WidgetTimeline {
    // Rule 10.
    if (json.toByteArray(Charsets.UTF_8).size > WidgetLimits.MAX_BYTES) fail("size")
    val root = readJson(json) as? Map<*, *> ?: fail("shape")
    val header = header(root, WidgetLimits.VERSION, TOP_KEYS + "daylight")
    val days = root["daylight"] as? List<*> ?: fail("daylight")
    if (days.size > 7) fail("daylight")
    val daylight = days.map {
      val day = it as? Map<*, *> ?: fail("daylight")
      exactKeys(day, setOf("startsAt", "sunriseHour", "sunsetHour"), "daylight")
      val rise = integer(day["sunriseHour"], "daylight")
      val set = integer(day["sunsetHour"], "daylight")
      if (rise !in 1L..19L || set !in 5L..23L || set - rise !in 4L..20L) fail("daylight")
      WidgetDaylight(instant(day["startsAt"]), rise.toInt(), set.toInt())
    }
    if (daylight.zipWithNext().any { (a, b) -> a.startsAt >= b.startsAt }) fail("daylight")
    // Rules 3, 7, 8 and 9.
    val entries = entries(root, header, WidgetEntry::startsAt) { parseEntry(it) }
    return WidgetTimeline(header.generatedAt, header.expiresAt, header.timeZone, header.language, header.language == "ar", header.colors, entries, daylight)
  }

  /** What both timelines share: their top-level fields, checked by rules 1, 2, 4, 5 and 6. */
  internal data class Header(val generatedAt: Long, val expiresAt: Long, val timeZone: String, val language: String, val colors: WidgetColors?)

  internal fun header(root: Map<*, *>, expectedVersion: Int, keys: Set<String> = TOP_KEYS): Header {
    exactKeys(root, keys, "keys")
    // Rule 1.
    val version = integer(root["version"], "version")
    if (version != expectedVersion.toLong()) fail("version")
    // Rule 2.
    val generatedAt = instant(root["generatedAt"])
    val expiresAt = instant(root["expiresAt"])
    // Rule 4.
    val timeZone = root["timeZone"] as? String ?: fail("zone")
    if (timeZone.isEmpty() || timeZone.length > 64 || !TIME_ZONE.matches(timeZone)) fail("zone")
    // Rule 5.
    val language = root["language"] as? String ?: fail("language")
    if (language != "en" && language != "ar") fail("language")
    val direction = root["direction"] as? String ?: fail("direction")
    if (direction != (if (language == "ar") "rtl" else "ltr")) fail("direction")
    // Rule 6.
    val colorMode = root["colorMode"] as? String ?: fail("colorMode")
    if (colorMode != "fixed" && colorMode != "system") fail("colorMode")
    val colorsValue = root["colors"]
    val colors = if (colorMode == "fixed") {
      parseColors(colorsValue as? Map<*, *> ?: fail("colors"))
    } else {
      if (colorsValue != null) fail("colors")
      null
    }
    return Header(generatedAt, expiresAt, timeZone, language, colors)
  }

  /** Rules 3 and 7: 1 to 64 entries, the first at generatedAt, strictly ordered, within the span. */
  internal fun <T> entries(root: Map<*, *>, header: Header, startsAt: (T) -> Long, parse: (Map<*, *>) -> T): List<T> {
    val list = root["entries"] as? List<*> ?: fail("entries")
    if (list.isEmpty() || list.size > WidgetLimits.MAX_ENTRIES) fail("entries")
    val parsed = list.map { parse(it as? Map<*, *> ?: fail("entry")) }
    val starts = parsed.map(startsAt)
    if (starts[0] != header.generatedAt) fail("first")
    for (index in 1 until starts.size) {
      if (starts[index] <= starts[index - 1]) fail("order")
    }
    if (header.expiresAt <= starts.last()) fail("expiry")
    if (header.expiresAt - header.generatedAt > WidgetLimits.MAX_SPAN_MS) fail("span")
    return parsed
  }

  private fun parseColors(map: Map<*, *>): WidgetColors {
    exactKeys(map, COLOR_KEYS, "colors")
    fun color(key: String): Int {
      val value = map[key] as? String ?: fail("colors")
      if (!COLOR.matches(value)) fail("colors")
      return (0xFF000000L or value.substring(1).toLong(16)).toInt()
    }
    return WidgetColors(color("surface"), color("textPrimary"), color("textSecondary"), color("accent"), color("accentText"))
  }

  private fun parseEntry(map: Map<*, *>): WidgetEntry {
    exactKeys(map, ENTRY_KEYS, "entryKeys")
    val tier = integer(map["tier"], "tier")
    if (tier < 0 || tier > WidgetLimits.MAX_TIER) fail("tier")
    val count = text(map["count"], 12, nullable = true, reason = "count")
    val line = text(map["line"], 48, nullable = true, reason = "line")
    if (count == null && line == null) fail("line")
    val lineTap = if (map["lineTap"] == null) null else enumValue(map["lineTap"], WidgetLimits.LINE_TAPS, "lineTap")
    val lineDescription = text(map["lineDescription"], 400, nullable = true, reason = "lineTap")
    if ((lineTap == null) != (lineDescription == null) || (lineTap != null && line == null)) fail("lineTap")
    return WidgetEntry(
      startsAt = instant(map["startsAt"]),
      state = enumValue(map["state"], WidgetLimits.STATES, "state"),
      level = enumValue(map["level"], WidgetLimits.LEVELS, "level"),
      scene = enumValue(map["scene"], WidgetLimits.SCENES, "scene"),
      pose = if (map["pose"] == null) null else enumValue(map["pose"], WidgetLimits.POSES, "pose"),
      flame = enumValue(map["flame"], WidgetLimits.FLAMES, "flame"),
      tier = tier.toInt(),
      count = count,
      line = line,
      lineKey = map["lineKey"] as? Boolean ?: fail("lineKey"),
      note = text(map["note"], 80, nullable = true, reason = "note"),
      later = text(map["later"], 48, nullable = true, reason = "later"),
      laterChip = text(map["laterChip"], 16, nullable = true, reason = "laterChip"),
      week = parseWeek(map["week"]),
      month = parseMonth(map["month"]),
      contentDescription = text(map["contentDescription"], 400, nullable = false, reason = "description")!!,
      tap = enumValue(map["tap"], WidgetLimits.TAPS, "tap"),
      lineTap = lineTap,
      lineDescription = lineDescription,
    )
  }

  private fun parseWeek(value: Any?): List<WidgetDay> {
    val list = value as? List<*> ?: fail("week")
    if (list.size != WidgetLimits.WEEK_DAYS) fail("week")
    return list.map {
      val day = it as? Map<*, *> ?: fail("week")
      exactKeys(day, DAY_KEYS, "week")
      WidgetDay(enumValue(day["mark"], WidgetLimits.DAY_MARKS, "week"), text(day["label"], 3, nullable = false, reason = "week")!!)
    }
  }

  private fun parseMonth(value: Any?): WidgetMonth? {
    if (value == null) return null
    val month = value as? Map<*, *> ?: fail("month")
    exactKeys(month, MONTH_KEYS, "month")
    val percent = integer(month["percent"], "month")
    if (percent < 0 || percent > 100) fail("month")
    return WidgetMonth(
      text(month["label"], 40, nullable = false, reason = "month")!!,
      text(month["short"], 16, nullable = false, reason = "month")!!,
      percent.toInt(),
    )
  }

  internal fun exactKeys(map: Map<*, *>, keys: Set<String>, reason: String) {
    if (map.keys != keys) fail(reason)
  }

  internal fun enumValue(value: Any?, allowed: Set<String>, reason: String): String {
    val text = value as? String ?: fail(reason)
    if (text !in allowed) fail(reason)
    return text
  }

  /** Rules 8 and 9: lengths in UTF-16 units, as JavaScript counts them, and no control characters. */
  internal fun text(value: Any?, max: Int, nullable: Boolean, reason: String): String? {
    if (value == null) {
      if (nullable) return null
      fail(reason)
    }
    val text = value as? String ?: fail(reason)
    if (text.isEmpty() || text.length > max) fail(reason)
    if (text.any { it.code <= 0x1F || it.code == 0x7F }) fail("control")
    return text
  }

  /** A JSON number with an integer value, as zod's int() accepts it (1, 1.0 or 1e3). */
  internal fun integer(value: Any?, reason: String): Long {
    val number = value as? BigDecimal ?: fail(reason)
    return try {
      number.stripTrailingZeros().let { if (it.scale() > 0) fail(reason) else it.longValueExact() }
    } catch (_: ArithmeticException) {
      fail(reason)
    }
  }

  internal fun instant(value: Any?): Long {
    val instant = integer(value, "instant")
    if (instant < WidgetLimits.MIN_INSTANT || instant > WidgetLimits.MAX_INSTANT) fail("instant")
    return instant
  }

  /** Strict JSON (RFC 8259) into maps, lists, strings, numbers, booleans and null. */
  internal fun readJson(json: String): Any? {
    try {
      JsonReader(StringReader(json)).use { reader ->
        reader.isLenient = false
        val value = readValue(reader, 0)
        if (reader.peek() != JsonToken.END_DOCUMENT) fail("syntax")
        return value
      }
    } catch (error: InvalidTimelineException) {
      throw error
    } catch (_: Exception) {
      fail("syntax")
    }
  }

  private fun readValue(reader: JsonReader, depth: Int): Any? {
    if (depth > 8) fail("depth")
    return when (reader.peek()) {
      JsonToken.BEGIN_OBJECT -> {
        val map = LinkedHashMap<String, Any?>()
        reader.beginObject()
        while (reader.hasNext()) map[reader.nextName()] = readValue(reader, depth + 1)
        reader.endObject()
        map
      }
      JsonToken.BEGIN_ARRAY -> {
        val list = ArrayList<Any?>()
        reader.beginArray()
        while (reader.hasNext()) list.add(readValue(reader, depth + 1))
        reader.endArray()
        list
      }
      JsonToken.STRING -> reader.nextString()
      JsonToken.NUMBER -> BigDecimal(reader.nextString())
      JsonToken.BOOLEAN -> reader.nextBoolean()
      JsonToken.NULL -> {
        reader.nextNull()
        null
      }
      else -> fail("syntax")
    }
  }

  internal fun fail(reason: String): Nothing = throw InvalidTimelineException(reason)
}

sealed class WidgetSelection {
  data class Entry(val entry: WidgetEntry, val nextBoundary: Long, val sky: GroveSky?) : WidgetSelection()
  data class Neutral(val reason: String) : WidgetSelection()
}

/** Rules 7.5, matching selectWidgetEntry in lib/widget/timeline.ts. */
object WidgetSelector {
  private val OFFSET_ZONE = Regex("^UTC([+-])(\\d{2}):(\\d{2})$")

  fun select(timeline: WidgetTimeline, nowMs: Long, zone: TimeZone): WidgetSelection {
    if (!zoneMatches(timeline.timeZone, zone, nowMs)) return WidgetSelection.Neutral("zone")
    val entries = timeline.entries
    if (nowMs < entries[0].startsAt) return WidgetSelection.Neutral("early")
    if (nowMs >= timeline.expiresAt) return WidgetSelection.Neutral("expired")
    var index = 0
    while (index + 1 < entries.size && entries[index + 1].startsAt <= nowMs) index += 1
    val next = if (index + 1 < entries.size) entries[index + 1].startsAt else timeline.expiresAt
    val entry = entries[index]
    val sky = if (entry.pose == null || entry.state == "day_off") null else {
      val day = timeline.daylight.lastOrNull { it.startsAt <= nowMs }
      day?.let { GroveSky.at(it, nowMs, zone, entry) }
    }
    return WidgetSelection.Entry(entry, minOf(next, sky?.nextAt ?: next), sky)
  }

  fun zoneMatches(id: String, device: TimeZone, nowMs: Long): Boolean {
    if (id == device.id) return true
    val named = TimeZone.getTimeZone(id)
    if (named.id == id && named.hasSameRules(device)) return true
    val match = OFFSET_ZONE.matchEntire(id) ?: return false
    val (sign, hours, minutes) = match.destructured
    val offsetMinutes = (hours.toInt() * 60 + minutes.toInt()) * (if (sign == "-") -1 else 1)
    return offsetMinutes * 60_000 == device.getOffset(nowMs)
  }
}

/**
 * Engagement 4.10: one entry of the "Today's page" widget, mirroring lib/widget/page.ts. The title is
 * the 2 by 2 line; the 4 by 2 size adds the detail.
 */
data class PageWidgetEntry(
  val startsAt: Long,
  val title: String,
  val detail: String?,
  val contentDescription: String,
  /** wird or home, as the Zayt widget's taps. */
  val tap: String,
)

data class PageWidgetTimeline(
  val generatedAt: Long,
  val expiresAt: Long,
  val timeZone: String,
  val language: String,
  val rtl: Boolean,
  val colors: WidgetColors?,
  val entries: List<PageWidgetEntry>,
)

/** The rules of pageWidgetTimelineSchema in lib/widget/page.ts, on the shared top-level checks. */
object PageWidgetTimelineParser {
  const val VERSION = 1
  const val TITLE_MAX = 64
  const val DETAIL_MAX = 64
  private val ENTRY_KEYS = setOf("startsAt", "title", "detail", "contentDescription", "tap")

  fun parse(json: String): PageWidgetTimeline {
    val parser = WidgetTimelineParser
    if (json.toByteArray(Charsets.UTF_8).size > WidgetLimits.MAX_BYTES) parser.fail("size")
    val root = parser.readJson(json) as? Map<*, *> ?: parser.fail("shape")
    val header = parser.header(root, VERSION)
    val entries = parser.entries(root, header, PageWidgetEntry::startsAt) { map ->
      parser.exactKeys(map, ENTRY_KEYS, "entryKeys")
      PageWidgetEntry(
        startsAt = parser.instant(map["startsAt"]),
        title = parser.text(map["title"], TITLE_MAX, nullable = false, reason = "title")!!,
        detail = parser.text(map["detail"], DETAIL_MAX, nullable = true, reason = "detail"),
        contentDescription = parser.text(map["contentDescription"], 400, nullable = false, reason = "description")!!,
        tap = parser.enumValue(map["tap"], WidgetLimits.TAPS, "tap"),
      )
    }
    return PageWidgetTimeline(header.generatedAt, header.expiresAt, header.timeZone, header.language, header.language == "ar", header.colors, entries)
  }
}

/** Rules 7.5 for the page widget: the entry active now and when the next one starts, or null for neutral. */
object PageWidgetSelector {
  data class Selection(val entry: PageWidgetEntry, val nextBoundary: Long)

  fun select(timeline: PageWidgetTimeline, nowMs: Long, zone: TimeZone): Selection? {
    if (!WidgetSelector.zoneMatches(timeline.timeZone, zone, nowMs)) return null
    val entries = timeline.entries
    if (nowMs < entries[0].startsAt || nowMs >= timeline.expiresAt) return null
    var index = 0
    while (index + 1 < entries.size && entries[index + 1].startsAt <= nowMs) index += 1
    return Selection(entries[index], if (index + 1 < entries.size) entries[index + 1].startsAt else timeline.expiresAt)
  }
}
