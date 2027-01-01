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

  fun image(wide: Boolean, dark: Boolean): Int {
    val frames = when {
      !daylight -> if (gold) GroveImages.goldMoon else GroveImages.moon
      gold -> if (dark) GroveImages.dimGoldSun else GroveImages.goldSun
      else -> if (dark) GroveImages.dimSun else GroveImages.sun
    }
    return if (wide) frames[frame].wide else frames[frame].square
  }

  companion object {
    private const val HOUR = 3_600_000L
    private const val HALF = HOUR / 2

    fun at(day: WidgetDaylight, now: Long, zone: TimeZone, entry: WidgetEntry): GroveSky {
      // Use the current wall-clock offset, not elapsed time since midnight.
      // A DST jump or a delayed launcher refresh selects the active frame directly.
      val local = now + zone.getOffset(now)
      val hour = (local / HOUR % 24).toInt()
      val rise = day.sunriseHour
      val set = day.sunsetHour
      val daylight = hour in rise until set
      val duration = if (daylight) set - rise else 24 - (set - rise)
      val elapsed = if (daylight) hour - rise else (hour - set + 24) % 24
      val last = elapsed == duration - 1
      val secondHalf = local % HOUR >= HALF
      // Each arc has two half-hour frames at either end. Spread the whole
      // hours over the middle frames so short winter days still reach the peak.
      val frame = when {
        elapsed == 0 -> if (secondHalf) 1 else 0
        last -> if (secondHalf) 23 else 22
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
