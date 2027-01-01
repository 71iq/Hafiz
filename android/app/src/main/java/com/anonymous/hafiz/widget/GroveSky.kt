package com.anonymous.hafiz.widget

import java.util.TimeZone
import kotlin.math.roundToInt

/** One local date, independent of the number of reminder and pose changes that day. */
data class WidgetDaylight(val startsAt: Long, val sunriseHour: Int, val sunsetHour: Int)

/** A scheduled still. The device never needs to run an animation to move the sky. */
data class GroveSky(
  val frame: Int,
  val daylight: Boolean,
  val gold: Boolean,
  val nextAt: Long,
) {
  // Keep text, flame and prop contrast in step with the artwork, even if an
  // early deadline has already given Zayt his evening expression.
  val inkScene: String get() = when {
    gold -> if (daylight) "radiant" else "radiant_night"
    !daylight -> if (frame < 3) "dusk" else "midnight"
    frame < 2 -> "sunrise"
    frame >= 19 -> "golden"
    else -> "day"
  }

  fun image(wide: Boolean, dark: Boolean, compact: Boolean = false): Int {
    val frames = when {
      !daylight -> if (gold) GroveImages.goldMoon else GroveImages.moon
      gold -> if (dark) GroveImages.dimGoldSun else GroveImages.goldSun
      else -> if (dark) GroveImages.dimSun else GroveImages.sun
    }
    val images = frames[frame]
    return when {
      compact -> images.compact
      wide -> images.wide
      else -> images.square
    }
  }

  companion object {
    private const val HOUR = 3_600_000L
    private const val HALF = HOUR / 2

    fun at(days: List<WidgetDaylight>, now: Long, zone: TimeZone, entry: WidgetEntry): GroveSky? {
      val i = days.indexOfLast { it.startsAt <= now }
      val day = days.getOrNull(i) ?: return null
      // Use the current wall-clock offset, not elapsed time since midnight.
      // A DST jump or a delayed launcher refresh selects the active frame directly.
      val local = now + zone.getOffset(now)
      val hour = (local / HOUR % 24).toInt()
      // Both sides of midnight must use the same two endpoints even when
      // tomorrow's sunset rounds to a different hour. At the edge of the
      // published week use the nearest known day.
      val previous = if (hour < day.sunriseHour) days.getOrNull(i - 1) else null
      val next = if (hour >= day.sunsetHour) days.getOrNull(i + 1) else null
      val rise = (next ?: day).sunriseHour
      val set = (previous ?: day).sunsetHour
      val daylight = hour in day.sunriseHour until day.sunsetHour
      val duration = if (daylight) set - rise else 24 - (set - rise)
      val elapsed = when {
        daylight -> hour - rise
        hour < day.sunriseHour -> 24 - set + hour
        else -> hour - set
      }
      val last = elapsed == duration - 1
      val secondHalf = local % HOUR >= HALF
      // Each arc has two half-hour frames at either end. Spread the whole
      // hours over the middle frames so short winter days still reach the peak.
      val frame = when {
        elapsed == 0 -> if (secondHalf) 1 else 0
        last -> if (secondHalf) 23 else 22
        duration == 3 -> 12
        else -> 2 + (19.0 * (elapsed - 1) / (duration - 3)).roundToInt()
      }
      val step = if (elapsed == 0 || last) HALF else HOUR
      val gold = when (entry.state) {
        "done", "safe", "earn_back_done", "milestone" -> true
        else -> false
      }
      return GroveSky(frame, daylight, gold, now + step - local % step)
    }
  }
}
